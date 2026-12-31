import { BrowserWindow } from 'electron'

const helperContents = new WeakSet<Electron.WebContents>()
// Why: web-contents-created and browser-window-created fire inside the BrowserWindow constructor, before helperContents.add.
let creatingHelperWindow = false

/** Windows Orca opens for its own work: never tabs, popouts or the app window. */
export function isHiddenHelperContents(contents: Electron.WebContents): boolean {
  return creatingHelperWindow || helperContents.has(contents)
}

export function markHiddenHelperContents(contents: Electron.WebContents): void {
  helperContents.add(contents)
}

export function openHiddenHelperWindow(
  session: Electron.Session,
  options: Electron.BrowserWindowConstructorOptions = {}
): BrowserWindow {
  creatingHelperWindow = true
  try {
    const window = new BrowserWindow({
      paintWhenInitiallyHidden: false,
      ...options,
      show: false,
      webPreferences: {
        ...options.webPreferences,
        session,
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false
      }
    })
    helperContents.add(window.webContents)
    return window
  } finally {
    creatingHelperWindow = false
  }
}
