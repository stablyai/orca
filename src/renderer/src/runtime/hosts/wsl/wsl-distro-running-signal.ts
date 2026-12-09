/**
 * Main's signal that a WSL distro which refused a background read (it was stopped) now runs,
 * however it started. Returns an unsubscribe; a no-op where the bridge is absent (web client).
 */
export function subscribeWslDistroRunning(listener: (distro: string) => void): () => void {
  const subscribe = window.api?.preflight?.onWslDistroRunning
  return typeof subscribe === 'function' ? subscribe(listener) : () => {}
}
