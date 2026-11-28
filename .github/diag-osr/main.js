const { app, BrowserWindow } = require('electron')
const mode = process.env.REPRO_MODE || 'all'
app.commandLine.appendSwitch('disable-dev-shm-usage')
app.disableHardwareAcceleration()
app.commandLine.appendSwitch('disable-gpu')
app.whenReady().then(async () => {
  const win = new BrowserWindow({
    show: false,
    width: 1280,
    height: 800,
    webPreferences: { offscreen: true, sandbox: true }
  })
  win.webContents.stopPainting()
  win.webContents.setFrameRate(Number(process.env.REPRO_FPS || 5))
  await win.loadURL('data:text/html,<html><body><h1>page</h1></body></html>')
  const dbg = win.webContents.debugger
  dbg.attach('1.3')
  const deadline = Date.now() + Number(process.env.REPRO_MS || 30000)
  let n = 0
  const capLoop = async () => {
    while (Date.now() < deadline) {
      await win.webContents.capturePage().catch(() => {})
      n++
    }
  }
  const resizeLoop = async () => {
    if (process.env.REPRO_NORESIZE) {
      return
    }
    while (Date.now() < deadline) {
      const w = 400 + Math.floor(Math.random() * 800),
        h = 300 + Math.floor(Math.random() * 500)
      if (mode !== 'emulation') {
        win.setSize(w, h)
      }
      if (mode !== 'setsize') {
        await dbg
          .sendCommand('Emulation.setDeviceMetricsOverride', {
            width: w,
            height: h,
            deviceScaleFactor: 1,
            mobile: false
          })
          .catch(() => {})
      }
      await new Promise((r) => setTimeout(r, Math.random() * 30))
    }
  }
  const castLoop = async () => {
    if (mode === 'nocast') {
      return
    }
    dbg.on('message', (_e, method, params) => {
      if (method === 'Page.screencastFrame') {
        dbg.sendCommand('Page.screencastFrameAck', { sessionId: params.sessionId }).catch(() => {})
      }
    })
    await dbg.sendCommand('Page.startScreencast', {
      format: 'jpeg',
      quality: 60,
      maxWidth: 1280,
      maxHeight: 800
    })
  }
  const rateLoop = async () => {
    while (Date.now() < deadline) {
      win.webContents.setFrameRate(Math.random() < 0.5 ? 5 : 60)
      await new Promise((r) => setTimeout(r, Math.random() * 50))
    }
  }
  await Promise.all([
    capLoop(),
    capLoop(),
    capLoop(),
    resizeLoop(),
    castLoop(),
    process.env.REPRO_RATE ? rateLoop() : null
  ])
  console.log(`survived captures=${n}`)
  app.exit(0)
})
