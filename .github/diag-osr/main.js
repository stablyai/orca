const { app, BrowserWindow } = require('electron')

const mode = process.env.REPRO_MODE
app.commandLine.appendSwitch('disable-dev-shm-usage')
app.disableHardwareAcceleration()
app.commandLine.appendSwitch('disable-gpu')
app.on('child-process-gone', (_e, d) => {
  console.log(`child gone ${d.type} ${d.reason} ${d.exitCode}`)
})
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const rateMatch = /rate(\d+)/.exec(mode)
const rate = rateMatch ? Number(rateMatch[1]) : 60
const serialized = mode.includes('serial')
const frames = mode.includes('raf1') ? 1 : 2

async function run() {
  const win = new BrowserWindow({
    show: false,
    width: 1280,
    height: 800,
    webPreferences: { offscreen: true, sandbox: true }
  })
  win.webContents.stopPainting()
  win.webContents.setFrameRate(rate)
  await win.loadURL('data:text/html,<html><body><h1>page</h1></body></html>')
  const dbg = win.webContents.debugger
  dbg.attach('1.3')
  const deadline = Date.now() + 25000
  let captures = 0
  let resizing = null
  const capturing = new Set()
  const waitFrames = () =>
    dbg.sendCommand('Runtime.evaluate', {
      expression: `new Promise((r) => { let n = ${frames}; const f = () => (--n ? requestAnimationFrame(f) : r(1)); requestAnimationFrame(f) })`,
      awaitPromise: true
    })
  const capLoop = async () => {
    while (!mode.includes('cast') && Date.now() < deadline) {
      if (serialized) {
        while (resizing) {
          await resizing
        }
      }
      const c = win.webContents.capturePage().catch(() => {})
      capturing.add(c)
      await c
      capturing.delete(c)
      captures++
    }
  }
  if (mode.includes('cast')) {
    dbg.on('message', (_e, method, params) => {
      if (method === 'Page.screencastFrame') {
        dbg.sendCommand('Page.screencastFrameAck', { sessionId: params.sessionId }).catch(() => {})
      }
    })
    await dbg.sendCommand('Page.startScreencast', { format: 'jpeg', quality: 60 })
  }
  const resizeLoop = async () => {
    while (Date.now() < deadline) {
      const w = 400 + Math.floor(Math.random() * 800)
      const h = 300 + Math.floor(Math.random() * 500)
      const step = (async () => {
        if (serialized) {
          await Promise.all(capturing)
        }
        await dbg
          .sendCommand('Emulation.setDeviceMetricsOverride', {
            width: w,
            height: h,
            deviceScaleFactor: 1,
            mobile: false
          })
          .catch(() => {})
        if (serialized) {
          await waitFrames().catch(() => {})
        }
      })()
      if (serialized) {
        resizing = step
      }
      await step
      resizing = null
      await sleep(Math.random() * 30)
    }
  }
  await Promise.all([capLoop(), capLoop(), capLoop(), resizeLoop()])
  console.log(`survived captures=${captures}`)
  app.exit(0)
}
app.whenReady().then(run)
