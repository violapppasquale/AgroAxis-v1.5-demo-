class GpsManager extends EventTarget {
  constructor() {
    super();
    this.serialPort = null;
    this.serialReader = null;
    this.serialWriter = null;
    this.serialActive = false;

    this.serialState = {
      lat: null,
      lng: null,
      spdKmh: null,
      course: null,
      alt: null,
      fixQuality: null,
      hdop: null,
      pdop: null,
      vdop: null,
      gst: { sigmaE: null, sigmaN: null, sigmaU: null },
      ubx: {
        hasFix: false,
        fixType: null,
        carrSoln: null,
        numSV: null,
        lat: null,
        lng: null,
        hAcc: null,
        vAcc: null,
        gSpeed: null,
        headMot: null,
      },
    };

    this.ubxState = { step: 0, cls: 0, id: 0, len: 0, pay: [], ckA: 0, ckB: 0 };
  }

  supportsSerial() {
    return 'serial' in navigator;
  }

  isRunning() {
    return this.serialActive;
  }

  hasSerialWriter() {
    return !!this.serialWriter;
  }

  getAltitude() {
    const alt = this.serialState?.alt;
    if (alt != null && isFinite(alt)) return alt;
    return null;
  }

  async startSerial() {
    if (!this.supportsSerial()) throw new Error('Web Serial non supportato');
    if (this.serialActive) return true;

    this.serialPort = await navigator.serial.requestPort();
    await this.serialPort.open({ baudRate: 115200 });

    this.serialWriter = this.serialPort.writable.getWriter();
    this.serialReader = this.serialPort.readable.getReader();

    this.serialActive = true;
    this.emit('started');
    this.emit('status', 'GPS: seriale');

    this.readLoop().catch((err) => {
      this.emit('error', err?.message || 'Errore lettura seriale');
      this.stopSerial();
    });
    return true;
  }

  async stopSerial() {
    this.serialActive = false;
    try {
      if (this.serialReader) {
        try { await this.serialReader.cancel(); } catch (_) {}
        try { this.serialReader.releaseLock(); } catch (_) {}
      }
    } catch (_) {}

    try {
      if (this.serialWriter) {
        try { this.serialWriter.releaseLock(); } catch (_) {}
      }
    } catch (_) {}

    try {
      if (this.serialPort) { await this.serialPort.close(); }
    } catch (_) {}

    this.serialPort = null;
    this.serialReader = null;
    this.serialWriter = null;
    this.emit('stopped');
  }

  async sendBytes(bytes) {
    if (!this.serialWriter) throw new Error('Writer non disponibile');
    return this.serialWriter.write(bytes);
  }

  async readLoop() {
    this.ubxReset();
    let lineBuf = '';
    while (this.serialActive) {
      const { value, done } = await this.serialReader.read();
      if (done || !value) break;
      for (let i = 0; i < value.length; i++) {
        const b = value[i];

        // UBX feed
        this.ubxFeedByte(b);

        // NMEA ASCII feed (accetta solo stampabili e CR/LF)
        if (b === 10) { // LF
          const line = lineBuf.trim();
          lineBuf = '';
          if (line.startsWith('$')) {
            try { this.parseNMEAline(line); } catch (_) {}
            // se non ho UBX valido, applico da NMEA
            if (!(this.serialState.ubx.hasFix && this.serialState.ubx.lat != null && this.serialState.ubx.lng != null)) {
              if (this.serialState.lat != null && this.serialState.lng != null) {
                const acc = this.estimateSerialAccuracy();
                this.emitPosition({
                  latlng: { lat: this.serialState.lat, lng: this.serialState.lng },
                  accuracy: acc,
                  alt: this.getAltitude() ?? 0,
                  source: 'nmea',
                });
              }
            }
          }
        } else if (b !== 13) { // ignora CR
          if ((b >= 0x20 && b <= 0x7E) || b === 0x24 || b === 0x2C) { // stampabili
            lineBuf += String.fromCharCode(b);
          }
        }
      }
    }
  }

  // ===== NMEA helpers =====
  nmeaToDecimal(ddmm, hemi) {
    if (ddmm == null) return null;
    const str = String(ddmm).trim();
    const dot = str.indexOf('.');
    if (dot < 0) return null;
    const intPart = str.slice(0, dot);
    if (intPart.length < 3) return null;
    const degLen = intPart.length - 2;
    const deg = parseInt(intPart.slice(0, degLen), 10);
    const min = parseFloat(str.slice(degLen));
    if (!isFinite(deg) || !isFinite(min)) return null;
    let dec = deg + (min / 60);
    if (hemi === 'S' || hemi === 'W') dec = -dec;
    return dec;
  }

  nmeaNum(x) {
    const v = parseFloat(x);
    if (!isFinite(v)) return null;
    if (v === 0) return 0;
    if (v >= 99) return null;
    return v;
  }

  parseNMEAline(line) {
    const s = line.trim();
    if (!s.startsWith('$')) return;
    const core = s.split('*')[0];
    const p = core.split(',');
    const type = p[0].slice(3); // GGA / RMC / GSA / GST

    if (type === 'RMC') {
      const valid = p[2] === 'A';
      const lat = this.nmeaToDecimal(p[3], p[4]);
      const lng = this.nmeaToDecimal(p[5], p[6]);
      const sog_knots = parseFloat(p[7] || '0');
      const cog = parseFloat(p[8] || '');
      if (valid && lat != null && lng != null && lat >= -90 && lat <= 90 && lng >= -180 && lng <= 180) {
        this.serialState.lat = lat; this.serialState.lng = lng;
      }
      if (isFinite(sog_knots)) this.serialState.spdKmh = sog_knots * 1.852;
      if (isFinite(cog)) this.serialState.course = cog;
    } else if (type === 'GGA') {
      this.serialState.fixQuality = parseInt(p[6] || '0', 10);
      const hd = this.nmeaNum(p[8]);
      if (hd != null) this.serialState.hdop = hd;
      const alt = parseFloat(p[9] || '');
      if (isFinite(alt)) this.serialState.alt = alt;
    } else if (type === 'GSA') {
      const pd = this.nmeaNum(p[15]);
      const hd = this.nmeaNum(p[16]);
      const vd = this.nmeaNum(p[17]);
      if (pd != null) this.serialState.pdop = pd;
      if (hd != null) this.serialState.hdop = hd;
      if (vd != null) this.serialState.vdop = vd;
    } else if (type === 'GST') {
      const sigmaLat = this.nmeaNum(p[6]);
      const sigmaLong = this.nmeaNum(p[7]);
      const sigmaAlt = this.nmeaNum(p[8]);
      if (sigmaLat != null) this.serialState.gst.sigmaN = sigmaLat;
      if (sigmaLong != null) this.serialState.gst.sigmaE = sigmaLong;
      if (sigmaAlt != null) this.serialState.gst.sigmaU = sigmaAlt;
    }
  }

  // ====== UBX NAV-PVT parser (BINARIO) ======
  ubxReset() { this.ubxState.step = 0; this.ubxState.len = 0; this.ubxState.pay = []; this.ubxState.ckA = 0; this.ubxState.ckB = 0; }

  ubxFeedByte(b) {
    const UBX = { SYNC1: 0xB5, SYNC2: 0x62, CLASS_NAV: 0x01, ID_PVT: 0x07 };
    switch (this.ubxState.step) {
      case 0: if (b === UBX.SYNC1) this.ubxState.step = 1; else this.ubxReset(); break;
      case 1: if (b === UBX.SYNC2) this.ubxState.step = 2; else this.ubxReset(); break;
      case 2: this.ubxState.cls = b; this.ubxState.ckA = 0; this.ubxState.ckB = 0; this.ubxAddChk(b); this.ubxState.step = 3; break;
      case 3: this.ubxState.id = b; this.ubxAddChk(b); this.ubxState.step = 4; break;
      case 4: this.ubxState.len = b; this.ubxAddChk(b); this.ubxState.step = 5; break;
      case 5: this.ubxState.len |= (b << 8); this.ubxAddChk(b); this.ubxState.pay = []; this.ubxState.step = this.ubxState.len ? 6 : 7; break;
      case 6:
        this.ubxState.pay.push(b); this.ubxAddChk(b);
        if (this.ubxState.pay.length >= this.ubxState.len) this.ubxState.step = 7;
        break;
      case 7: // CK_A
        if (b !== this.ubxState.ckA) { this.ubxReset(); break; }
        this.ubxState.step = 8; break;
      case 8: // CK_B
        if (b !== this.ubxState.ckB) { this.ubxReset(); break; }
        this.ubxHandleFrame(this.ubxState.cls, this.ubxState.id, this.ubxState.pay);
        this.ubxReset();
        break;
      default:
        this.ubxReset();
    }
  }

  ubxAddChk(b) { this.ubxState.ckA = (this.ubxState.ckA + b) & 0xFF; this.ubxState.ckB = (this.ubxState.ckB + this.ubxState.ckA) & 0xFF; }
  rdU1(p, i) { return p[i] & 0xFF; }
  rdI4(p, i) { let v = p[i] | (p[i + 1] << 8) | (p[i + 2] << 16) | (p[i + 3] << 24); return v | 0; }
  rdU2(p, i) { return (p[i] | (p[i + 1] << 8)) & 0xFFFF; }
  rdU4(p, i) { return (p[i] | (p[i + 1] << 8) | (p[i + 2] << 16) | (p[i + 3] << 24)) >>> 0; }

  ubxHandleFrame(cls, id, pay) {
    const UBX = { CLASS_NAV: 0x01, ID_PVT: 0x07 };
    if (cls === UBX.CLASS_NAV && id === UBX.ID_PVT) {
      // NAV-PVT layout (v27+)
      const fixType = this.rdU1(pay, 20); // 0..5
      const flags = this.rdU1(pay, 21);
      const numSV = this.rdU1(pay, 23);
      const lon1e7 = this.rdI4(pay, 24);
      const lat1e7 = this.rdI4(pay, 28);
      const hAccmm = this.rdU4(pay, 40); // mm
      const vAccmm = this.rdU4(pay, 44); // mm
      const gSpeed = this.rdI4(pay, 60); // mm/s
      const headMot = this.rdI4(pay, 64); // 1e-5 deg

      const carrSoln = (flags >> 6) & 0x03; // 0 none,1 float,2 fixed
      const hasFix = (fixType >= 2); // 2D/3D/DR ecc.

      this.serialState.ubx.hasFix = hasFix;
      this.serialState.ubx.fixType = fixType;
      this.serialState.ubx.carrSoln = carrSoln;
      this.serialState.ubx.numSV = numSV;
      this.serialState.ubx.lat = lat1e7 / 1e7;
      this.serialState.ubx.lng = lon1e7 / 1e7;
      this.serialState.ubx.hAcc = hAccmm / 1000; // → metri
      this.serialState.ubx.vAcc = vAccmm / 1000;
      this.serialState.ubx.gSpeed = gSpeed * 0.0036; // mm/s → km/h
      this.serialState.ubx.headMot = headMot / 100000;

      if (hasFix && isFinite(this.serialState.ubx.lat) && isFinite(this.serialState.ubx.lng)) {
        const acc = this.estimateSerialAccuracy(); // userà hAcc se presente
        this.emitPosition({
          latlng: { lat: this.serialState.ubx.lat, lng: this.serialState.ubx.lng },
          accuracy: acc,
          alt: this.getAltitude() ?? 0,
          source: 'ubx',
          ubx: { ...this.serialState.ubx },
        });
      }
    }
  }

  // Accuratezza: preferisci UBX.hAcc, poi GST, poi HDOP×UERE
  estimateSerialAccuracy() {
    if (this.serialState.ubx.hasFix && this.serialState.ubx.hAcc != null && isFinite(this.serialState.ubx.hAcc)) {
      return Math.max(0.3, Math.min(this.serialState.ubx.hAcc, 10)); // clamp 0.3..10 m
    }
    const sE = this.serialState.gst.sigmaE;
    const sN = this.serialState.gst.sigmaN;
    if (sE != null && sN != null) {
      const cep95 = 2.146 * Math.sqrt(sE * sE + sN * sN);
      return Math.max(0.5, Math.min(cep95, 15));
    }
    const fq = this.serialState.fixQuality;
    let uere = 5;
    if (fq === 2) uere = 3;
    else if (fq === 4) uere = 0.02;
    else if (fq === 5) uere = 0.1;
    const hd = this.serialState.hdop ?? this.serialState.pdop ?? null;
    if (hd != null) {
      const acc = hd * uere;
      return Math.max(0.5, Math.min(acc, 15));
    }
    return 8;
  }

  emitPosition(detail) {
    this.emit('position', detail);
  }

  emit(eventName, detail) {
    this.dispatchEvent(new CustomEvent(eventName, { detail }));
  }
}

window.GpsManager = GpsManager;
