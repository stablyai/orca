// Electron supplies an untyped webContents option; adopting it preserves OAuth opener/session state.
export type PopupChildWindowOptions = Electron.BrowserWindowConstructorOptions & {
  webContents?: Electron.WebContents
  nativeWindow?: Electron.BrowserWindow
  // Cmd/Ctrl+Shift-click supplies no page; only GET requests can be reloaded by URL.
  loadInitialUrl?: boolean
  // Referrer when main loads a noopener GET popup directly without CreateNewWindow.
  initialLoadOptions?: Electron.LoadURLOptions
  // An agent's input opened it: create hidden, shown once the user is in Orca so it never takes focus.
  showWhenAppActive?: boolean
  // Places the popup on this page's display; the OS would pick the primary one.
  openerPage?: Electron.WebContents
}

export type PopupOriginBarWindow = {
  contentWebContents: Electron.WebContents
  close: () => void
  onClosed: (listener: () => void) => void
}
