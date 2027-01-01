// Keep this error independent of Electron so Node hosts can load the runtime.
export class BrowserError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly data?: unknown
  ) {
    super(message)
  }
}

/** The page's window dropped it before it registered: closed, or moved to another window. */
export class BrowserPageDroppedError extends BrowserError {
  constructor(
    browserPageId: string,
    readonly windowKey: string | null
  ) {
    super('browser_tab_not_found', `Browser page ${browserPageId} was closed`)
  }
}
