# AgroAxis

**AgroAxis** is a precision agriculture application designed for field planning and GPS-guided operations. It helps farmers and agricultural professionals plan planting grids and fence installations with centimeter-level accuracy using RTK GPS and NTRIP correction services.

## Features

### 🌱 Planting Mode
- Generate precise planting grids within field boundaries
- Configurable spacing between plants
- Adjustable margin from field edges
- Grid orientation options (aligned to polygon edge or North-South)
- Performance optimization for large fields (automatic spacing adjustment)

### 🚧 Fence Mode
- Generate fence post positions along field perimeter
- Configurable spacing between posts
- Option to include or exclude corner vertices
- Automatic perimeter calculation

### 🗺️ Interactive Mapping
- **Mapbox GL JS** integration with satellite imagery
- Click-to-add field vertices directly on the map
- Real-time visualization of:
  - Field boundaries
  - Workable area (planting mode)
  - Generated points (plants or fence posts)
  - User GPS position with accuracy circle
  - Planted/completed points (marked in red)

### 📍 GPS Integration
- **Web Serial API** support for GNSS receivers (UBX protocol)
- Real-time position tracking
- Accuracy visualization
- Position following mode
- Automatic proximity detection and alerts

### 📡 NTRIP Correction Support
- WebSocket bridge for NTRIP RTK correction streams
- Automatic GGA sentence generation and transmission
- Support for SSL/TLS encrypted connections
- Real-time RTCM data forwarding to GNSS receiver

### 🎯 Proximity Alerts
- Automatic detection when approaching planting/fence points
- Visual and audio notifications
- Vibration support (mobile devices)
- One-tap confirmation to mark points as completed
- Configurable proximity threshold (default: 0.5 meters)

### 📊 Data Management
- **CSV Export**: Export all generated points with coordinates and completion status
- **Statistics**: Real-time calculation of:
  - Total field area (m² and hectares)
  - Workable area (planting mode) or perimeter (fence mode)
  - Total number of points generated

## Architecture

### Frontend
- Pure HTML/CSS/JavaScript (no build step required)
- **Mapbox GL JS** for interactive maps
- **Turf.js** for geospatial calculations
- **Web Serial API** for GNSS receiver communication
- Responsive design with fullscreen support

### Backend
- **Node.js** WebSocket bridge server
- NTRIP client for RTK correction streams
- TCP/TLS connection handling
- RTCM data forwarding to frontend

## Installation

### Prerequisites
- **Node.js** 14+ (for backend)
- Modern web browser with Web Serial API support:
  - Chrome/Edge 89+
  - Opera 75+
  - (Firefox and Safari do not support Web Serial API)

### Backend Setup

1. Navigate to the backend directory:
```bash
cd backend
```

2. Install dependencies:
```bash
npm install
```

3. (Optional) Configure environment variables by copying `.env.example`:
```bash
cp .env.example .env
```

4. Start the NTRIP bridge server:
```bash
npm start
```

The server will start on port `8081` by default (configurable via `PORT` environment variable).

### Frontend Setup

1. Configure Mapbox access token:
   - **If you already have a `config.js` file** with your Mapbox token, you can use it directly (no changes needed).
   - **If you don't have `config.js`**, create it in the `frontend` directory:
   ```javascript
   const CONFIG = {
     MAPBOX_TOKEN: 'your-mapbox-token-here'
   };
   ```
   - Get your token from [Mapbox](https://account.mapbox.com/access-tokens/)
   - **Note**: The `config.js` file is typically excluded from version control (`.gitignore`) to keep your token secure.

2. Serve the frontend:
   - Use any HTTP server (required for Web Serial API)
   - For local development:
     ```bash
     # Using Python 3
     cd frontend
     python3 -m http.server 8000
     
     # Or using Node.js http-server
     npx http-server frontend -p 8000
     ```

3. Open in browser:
   - Navigate to `http://localhost:8000/Index.html`
   - **Important**: Use `http://localhost` or `https://` - Web Serial API requires a secure context

## Usage

### 1. Define Field Boundaries

**Option A: Click on Map**
- Click the "Aggiunta da mappa: ATTIVA" button to enable map clicking
- Click on the map to add vertices
- Minimum 3 points required

**Option B: Manual Input**
- Enter coordinates in the textarea (one per line: `lng,lat`)
- Example:
  ```
  16.58672,38.90550
  16.58902,38.90521
  16.58846,38.90394
  ```

### 2. Select Mode

Choose between:
- **Planting Mode**: Generate grid of planting points
- **Fence Mode**: Generate fence post positions

### 3. Configure Parameters

**Planting Mode:**
- Spacing between plants (meters)
- Margin from field edge (meters)
- Grid orientation
- Maximum points limit (for performance)

**Fence Mode:**
- Spacing between posts (meters)
- Include/exclude corner vertices

### 4. Generate Points

Click "Calcola & Disegna" to generate and visualize points on the map.

### 5. GPS Setup

1. Connect your GNSS receiver via USB
2. Click "Avvia GPS"
3. Select the serial port when prompted
4. Enable "Segui posizione" to auto-center map on your position

### 6. NTRIP Correction (Optional)

For RTK accuracy:

1. Ensure GPS is running (serial connection active)
2. Enter NTRIP caster details:
   - Bridge WebSocket URL (default: `ws://localhost:8081`)
   - Caster host (e.g., `rtk2go.com`)
   - Port (default: 2101)
   - Mountpoint
   - Username and password (if required)
   - SSL/TLS option
3. Click "Connetti NTRIP"
4. Wait for "STREAMING ATTIVO" confirmation

### 7. Field Work

- Move to the field with your device
- When approaching a point (within 0.5m), a proximity alert will appear
- Confirm planting/completion by tapping the confirmation button
- Completed points are marked in red on the map

### 8. Export Data

Click "Esporta CSV" to download all points with coordinates and completion status.

## Configuration

### Backend Environment Variables

Create a `.env` file in the `backend` directory:

```env
PORT=8081
NTRIP_HOST=rtk2go.com
NTRIP_PORT=2101
NTRIP_MOUNT=MOUNT1
NTRIP_USER=your_username
NTRIP_PASSWORD=your_password
NTRIP_SSL=false
```

### Frontend Configuration

Edit `frontend/config.js`:

```javascript
const CONFIG = {
  MAPBOX_TOKEN: 'your-mapbox-token-here'
};
```

## Browser Compatibility

| Feature | Chrome/Edge | Firefox | Safari |
|---------|------------|---------|--------|
| Web Serial API | ✅ 89+ | ❌ | ❌ |
| WebSocket | ✅ | ✅ | ✅ |
| Geolocation | ✅ | ✅ | ✅ |
| Fullscreen API | ✅ | ✅ | ✅ |

**Note**: For GNSS receiver support, Chrome/Edge is required.

## Technical Details

### GPS Protocol Support
- **NMEA**: Standard GPS sentences (GGA, RMC, etc.)
- **UBX**: u-blox binary protocol for enhanced accuracy and status

### NTRIP Integration
- Automatic GGA sentence generation from GPS position
- Throttled transmission (max 1 per 5 seconds)
- RTCM3 data forwarding to GNSS receiver via serial port

### Geospatial Calculations
- Uses **Turf.js** for:
  - Polygon area calculation
  - Point-in-polygon tests
  - Distance calculations
  - Buffer operations
  - Coordinate transformations

## Troubleshooting

### Map Not Loading
- Check Mapbox token in `config.js`
- Verify internet connection
- Check browser console for errors

### GPS Not Working
- Ensure browser supports Web Serial API (Chrome/Edge)
- Use `http://localhost` or `https://` (not `file://`)
- Check USB connection to GNSS receiver
- Verify correct serial port selection

### NTRIP Connection Issues
- Ensure backend server is running
- Check WebSocket URL (default: `ws://localhost:8081`)
- Verify NTRIP caster credentials
- Check firewall settings
- Ensure GPS serial connection is active before connecting NTRIP

### Performance Issues
- Reduce maximum points limit
- Increase spacing between points
- Close other browser tabs
- Use a more powerful device

## License

This project is provided as-is for agricultural use.

## Contributing

Contributions are welcome! Please ensure:
- Code follows existing style
- Features are tested
- Documentation is updated

## Support

For issues and questions, please check:
- Browser console for errors
- Backend server logs
- GPS receiver documentation
- NTRIP caster documentation

---

**AgroAxis** - Precision Agriculture Made Simple
