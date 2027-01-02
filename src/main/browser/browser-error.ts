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

/** For a look at an element after a change: a change that opens another page leaves nothing to read. */
export function rethrowElementRefusal(error: unknown): void {
  if (error instanceof BrowserError && error.code === 'browser_element_not_interactable') {
    throw error
  }
}
