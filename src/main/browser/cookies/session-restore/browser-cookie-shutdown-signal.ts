// Shared synchronous quit/shutdown fence for all cookie restores, copies, and CDP helper sessions.
let shuttingDown = false
const shutdownController = new AbortController()
const activeDisposers = new Set<() => void>()

export function isBrowserCookieShuttingDown(): boolean {
  return shuttingDown
}

export function getBrowserCookieShutdownSignal(): AbortSignal {
  return shutdownController.signal
}

export function registerActiveCookieDebuggerStore(dispose: () => void): () => void {
  if (shuttingDown) {
    dispose()
    return () => {}
  }
  activeDisposers.add(dispose)
  return () => {
    activeDisposers.delete(dispose)
  }
}

export function beginBrowserCookieShutdown(): void {
  if (shuttingDown) {
    return
  }
  shuttingDown = true
  shutdownController.abort(new Error('browser_session_cookies_quitting'))
  const disposers = [...activeDisposers]
  activeDisposers.clear()
  for (const dispose of disposers) {
    try {
      dispose()
    } catch {
      // Best-effort helper teardown during quit.
    }
  }
}
