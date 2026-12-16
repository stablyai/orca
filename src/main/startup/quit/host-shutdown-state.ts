// Set synchronously once the host commits to shutting down (Electron will-quit, orcad shutdown admission).
let hostShuttingDown = false
const shutdownListeners = new Set<() => void>()

export function markHostShuttingDown(): void {
  if (hostShuttingDown) {
    return
  }
  hostShuttingDown = true
  const listeners = [...shutdownListeners]
  shutdownListeners.clear()
  for (const listener of listeners) {
    try {
      listener()
    } catch {
      // Shutdown cleanup callbacks stay best-effort so one failure cannot skip later fences.
    }
  }
}

export function isHostShuttingDown(): boolean {
  return hostShuttingDown
}

/** Runs synchronously when the host commits to shutting down (or immediately if already shutting down). */
export function onHostShutdown(listener: () => void): () => void {
  if (hostShuttingDown) {
    listener()
    return () => {}
  }
  shutdownListeners.add(listener)
  return () => {
    shutdownListeners.delete(listener)
  }
}
