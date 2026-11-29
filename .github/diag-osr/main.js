const { app, BrowserWindow } = require('electron')

const mode = process.env.REPRO_MODE
app.commandLine.appendSwitch('disable-dev-shm-usage')
app.disableHardwareAcceleration()
app.commandLine.appendSwitch('disable-gpu')
app.on('child-process-gone', (_e, d) =>
  console.log(`child gone ${d.type} ${d.reason} ${d.exitCode}`)
)

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const useCapture = mode.includes('cap')
const useCast = mode.includes('cast')
const useRate = /rate|change|throttle|rehide|invalidate/.test(mode)
const useEmu = mode.includes('emu')

async function exercisePage(resizes, ms) {
  const win = new BrowserWindow({
    show: false,
    width: 1280,
    height: 800,
    webPreferences: { offscreen: true, sandbox: true }
  })
  win.webContents.stopPainting()
  win.webContents.setFrameRate(5)
  await win.loadURL('data:text/html,<html><body><h1>page</h1></body></html>')
  const dbg = win.webContents.debugger
  dbg.attach('1.3')
  const deadline = Date.now() + ms
  const capLoop = async () => {
    while (useCapture && Date.now() < deadline) {
      await win.webContents.capturePage().catch(() => {})
    }
  }
  if (useCast) {
    dbg.on('message', (_e, method, params) => {
      if (method === 'Page.screencastFrame') {
        dbg.sendCommand('Page.screencastFrameAck', { sessionId: params.sessionId }).catch(() => {})
      }
    })
    await dbg.sendCommand('Page.startScreencast', { format: 'jpeg', quality: 60 })
  }
  const rateLoop = async () => {
    if (mode.includes('samerate')) {
      while (Date.now() < deadline) {
        win.webContents.setFrameRate(60)
        await sleep(Math.random() * 50)
      }
      return
    }
    if (mode.includes('slowchange')) {
      while (Date.now() < deadline) {
        win.webContents.setFrameRate(win.webContents.getFrameRate() === 60 ? 5 : 60)
        await sleep(2000)
      }
      return
    }
    if (mode.includes('throttle')) {
      while (Date.now() < deadline) {
        win.webContents.setBackgroundThrottling(Math.random() < 0.5)
        await sleep(Math.random() * 50)
      }
      return
    }
    if (mode.includes('rehide')) {
      while (Date.now() < deadline) {
        win.webContents
          .capturePage({ x: 0, y: 0, width: 0, height: 0 }, { stayHidden: true })
          .catch(() => {})
        await sleep(Math.random() * 50)
      }
      return
    }
    if (mode.includes('invalidate')) {
      while (Date.now() < deadline) {
        win.webContents.invalidate()
        await sleep(Math.random() * 50)
      }
      return
    }
    while (useRate && Date.now() < deadline) {
      win.webContents.setFrameRate(Math.random() < 0.5 ? 5 : 60)
      await sleep(Math.random() * 50)
    }
  }
  const resizeLoop = async () => {
    for (let i = 0; useEmu && i < resizes && Date.now() < deadline; i++) {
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
      await dbg.sendCommand('Emulation.setVisibleSize', { width: w, height: h }).catch(() => {})
      await sleep(Math.random() * Math.max(30, ms / resizes))
    }
  }
  await Promise.all([capLoop(), capLoop(), resizeLoop(), rateLoop()])
  dbg.detach()
  win.destroy()
}

app.whenReady().then(async () => {
  if (mode.startsWith('realistic')) {
    for (let p = 0; p < 30; p++) {
      await exercisePage(3, 1500)
    }
  } else {
    await exercisePage(100000, 25000)
  }
  console.log('survived')
  app.exit(0)
})
