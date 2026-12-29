// LAB ONLY. electron electron-main.cjs <bundle>   with BENCH="<cpu|mem> <kind>"; the window is never shown.
const { app, BrowserWindow, ipcMain } = require('electron')
const { writeFileSync } = require('node:fs')
app.commandLine.appendSwitch('js-flags', '--expose-gc')
app.dock?.hide()
// Traced run only: every collection and every row's start and end, by wrapping what the page already calls.
const TRACE = `{
  const { performance: clock, PerformanceObserver } = require('node:perf_hooks'), cpu = process.cpuUsage.bind(process)
  const T = (window.collections = { rows: [], gcs: [] })
  new PerformanceObserver((l) => { for (const e of l.getEntries()) T.gcs.push([e.startTime, e.duration, e.detail.kind]) }).observe({ entryTypes: ['gc'] })
  process.cpuUsage = (from) => {
    if (!from) { T.rows.push([clock.now(), 0]); return cpu() }
    const used = cpu(from); T.rows.at(-1)[1] = clock.now(); return used
  }
}; undefined`
ipcMain.on('done', async (e, s) => {
  if (process.env.TRACE_OUT) {
    await new Promise((r) => setTimeout(r, 200))
    const seen = await e.sender.executeJavaScript('JSON.stringify(window.collections)')
    writeFileSync(process.env.TRACE_OUT, seen)
  }
  writeFileSync(process.env.BENCH_OUT, s)
  app.exit(0)
})
app.whenReady().then(async () => {
  const w = new BrowserWindow({
    show: false,
    width: 1200,
    height: 800,
    webPreferences: { nodeIntegration: true, contextIsolation: false, backgroundThrottling: false }
  })
  w.webContents.on('render-process-gone', () => app.exit(3))
  await w.loadURL('data:text/html,<body></body>')
  if (process.env.TRACE_OUT) await w.webContents.executeJavaScript(TRACE)
  await w.webContents.executeJavaScript(
    `require(${JSON.stringify(process.argv.at(-1))}); undefined`
  )
})
