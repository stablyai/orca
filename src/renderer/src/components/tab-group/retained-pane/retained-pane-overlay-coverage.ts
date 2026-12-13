const activeCoverCountByKey = new Map<string, number>()
const listenersByKey = new Map<string, Set<() => void>>()

export function retainedPaneCoverageKey(worktreeId: string, groupId: string): string {
  return `${worktreeId}\0${groupId}`
}

export function isRetainedPaneGroupCoveredByOverlay(key: string): boolean {
  return (activeCoverCountByKey.get(key) ?? 0) > 0
}

function notifyKey(key: string): void {
  const listeners = listenersByKey.get(key)
  if (!listeners) {
    return
  }
  for (const listener of listeners) {
    listener()
  }
}

export function subscribeRetainedPaneOverlayCoverage(
  key: string,
  listener: () => void
): () => void {
  let listeners = listenersByKey.get(key)
  if (!listeners) {
    listeners = new Set()
    listenersByKey.set(key, listeners)
  }
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
    if (listeners.size === 0) {
      listenersByKey.delete(key)
    }
  }
}

export function registerVisibleCoveringOverlay(key: string): () => void {
  const next = (activeCoverCountByKey.get(key) ?? 0) + 1
  activeCoverCountByKey.set(key, next)
  if (next === 1) {
    notifyKey(key)
  }
  let released = false
  return () => {
    if (released) {
      return
    }
    released = true
    const current = activeCoverCountByKey.get(key) ?? 0
    if (current <= 1) {
      activeCoverCountByKey.delete(key)
      notifyKey(key)
    } else {
      activeCoverCountByKey.set(key, current - 1)
    }
  }
}
