/** A selected workspace's stream that its host refused or ended, as the active subscription saw it. */
export type SessionTabsStreamEnd = { environmentId: string; worktreeId: string }

const listeners = new Set<(end: SessionTabsStreamEnd) => void>()

export function onSessionTabsStreamEnded(
  listener: (end: SessionTabsStreamEnd) => void
): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function noteSessionTabsStreamEnded(end: SessionTabsStreamEnd): void {
  for (const listener of listeners) {
    listener(end)
  }
}
