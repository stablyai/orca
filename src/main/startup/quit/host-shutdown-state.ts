// Set synchronously once the host commits to shutting down (Electron will-quit, orcad shutdown admission).
let hostShuttingDown = false
const hostShutdownController = new AbortController()

export function markHostShuttingDown(): void {
  hostShuttingDown = true
  hostShutdownController.abort()
}

export function isHostShuttingDown(): boolean {
  return hostShuttingDown
}

/** Aborted synchronously when the host commits to shutting down; listeners detach when work settles. */
export function getHostShutdownSignal(): AbortSignal {
  return hostShutdownController.signal
}
