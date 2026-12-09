/**
 * Main's signal that a WSL distro which refused a background read (it was stopped) now runs,
 * however it started. Listeners get the distro lower-cased, or null when the sender named none
 * (treat as unknown). Returns an unsubscribe; a no-op where the bridge is absent (web client).
 */
export function subscribeWslDistroRunning(listener: (distro: string | null) => void): () => void {
  const subscribe = window.api?.preflight?.onWslDistroRunning
  return typeof subscribe === 'function'
    ? subscribe((distro: unknown) =>
        listener(typeof distro === 'string' && distro.trim() ? distro.trim().toLowerCase() : null)
      )
    : () => {}
}
