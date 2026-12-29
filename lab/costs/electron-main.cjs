// LAB ONLY. electron electron-main.cjs <bundle>   with BENCH="<cpu|mem> <kind>"; the window is never shown.
const { app, BrowserWindow, ipcMain } = require('electron')
const { writeFileSync } = require('node:fs')
app.commandLine.appendSwitch('js-flags', '--expose-gc ' + (process.env.JSF ?? ''))
app.dock?.hide()
ipcMain.on('done', (_, s) => {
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
  await w.webContents.executeJavaScript(
    `require(${JSON.stringify(process.argv.at(-1))}); undefined`
  )
})
