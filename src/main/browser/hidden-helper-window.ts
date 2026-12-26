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

export function openHiddenHelperWindow(session: Electron.Session, silent = false): BrowserWindow {
  creatingHelperWindow = true
  try {
    const window = new BrowserWindow({
      show: false,
      ...(silent ? { focusable: false } : {}),
      paintWhenInitiallyHidden: false,
      webPreferences: {
        session,
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        ...(silent ? { disableDialogs: true } : {})
      }
    })
    helperContents.add(window.webContents)
    return window
  } finally {
    creatingHelperWindow = false
  }
}
