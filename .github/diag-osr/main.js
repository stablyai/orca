const { app, BrowserWindow } = require('electron')

const mode = process.env.REPRO_MODE
app.commandLine.appendSwitch('disable-dev-shm-usage')
app.disableHardwareAcceleration()
app.commandLine.appendSwitch('disable-gpu')
app.on('child-process-gone', (_e, d) => {
  console.log(`child gone ${d.type} ${d.reason} ${d.exitCode}`)
})
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function run() {
  const win = new BrowserWindow({
    show: false,
    width: 1280,
    height: 800,
    webPreferences: { offscreen: true, sandbox: true }
  })
  win.webContents.stopPainting()
  if (mode !== 'default60') {
    win.webContents.setFrameRate(mode === 'set60-before' ? 60 : 5)
  }
  await win.loadURL('data:text/html,<html><body><h1>page</h1></body></html>')
  if (mode === 'five-then-60' || mode === 'five-then-60-then-60') {
    win.webContents.setFrameRate(60)
  }
  if (mode === 'default60-set60') {
    win.webContents.setFrameRate(60)
  }
  const dbg = win.webContents.debugger
  dbg.attach('1.3')
  const deadline = Date.now() + 25000
  const capLoop = async () => {
    while (Date.now() < deadline) {
      await win.webContents.capturePage().catch(() => {})
    }
  }
  const resizeLoop = async () => {
    let again = mode === 'five-then-60-then-60'
    while (Date.now() < deadline) {
      if (again && deadline - Date.now() < 12000) {
        again = false
        win.webContents.setFrameRate(60)
      }
      const w = 400 + Math.floor(Math.random() * 800)
      const h = 300 + Math.floor(Math.random() * 500)
      await dbg
        .sendCommand('Emulation.setDeviceMetricsOverride', {
          width: w,
          height: h,
          deviceScaleFactor: 1,
          mobile: false
        })
        .catch(() => {})
      await sleep(Math.random() * 30)
    }
  }
  await Promise.all([capLoop(), capLoop(), capLoop(), resizeLoop()])
  console.log('survived')
  app.exit(0)
}
app.whenReady().then(run)
