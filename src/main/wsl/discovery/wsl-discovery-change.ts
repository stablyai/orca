type DiscoveryUpdate = { changed: boolean; defaultConfirmed: boolean }
type DiscoveryListener = (update: DiscoveryUpdate) => void
const listeners = new Map<DiscoveryListener, boolean>()
let revision = 0

/** Runtime resolution reads the WSL discovery caches, so a changed answer can move a repo's Git route. */
export function onWslDiscoveryChanged(
  listener: DiscoveryListener,
  options?: { includeDefaultConfirmations?: boolean }
): () => void {
  listeners.set(listener, !!options?.includeDefaultConfirmations)
  return () => listeners.delete(listener)
}

export function getWslDiscoveryRevision(): number {
  return revision
}

/** Synchronous: owners must stop trusting a route the new answer replaced before anything else runs. */
export function notifyWslDiscoveryChanged(
  update: DiscoveryUpdate = { changed: true, defaultConfirmed: false }
): void {
  if (update.changed) {
    revision += 1
  }
  for (const [listener, includeConfirmations] of listeners) {
    if (!update.changed && !(includeConfirmations && update.defaultConfirmed)) {
      continue
    }
    try {
      listener(update)
    } catch (error) {
      // A listener failure must not break the discovery write that notified it.
      console.warn('[wsl] discovery change listener failed:', error)
    }
  }
}
