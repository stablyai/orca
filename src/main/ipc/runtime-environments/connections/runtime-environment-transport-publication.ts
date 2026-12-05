type PublicationListener = (environmentId: string) => void

const listeners = new Set<PublicationListener>()

/** Hears every newly cached transport, status owner or browser route, so a caller that resolved a
 *  server before its removal and publishes after the removal scan is still retired (#20995). */
export function onRuntimeEnvironmentTransportPublished(listener: PublicationListener): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function noteRuntimeEnvironmentTransportPublished(environmentId: string): void {
  for (const listener of listeners) {
    try {
      listener(environmentId)
    } catch (error) {
      console.warn('[runtime-environments] transport publication listener failed:', error)
    }
  }
}
