// Whether the inbox is mounted: it prunes bot item marks itself, so the rail's pruner stands down meanwhile.
let openCount = 0
const listeners = new Set<() => void>()

/** Counts this inbox as open until the returned release runs. */
export function holdActivityInboxOpen(): () => void {
  openCount += 1
  listeners.forEach((listener) => listener())
  return () => {
    openCount -= 1
    listeners.forEach((listener) => listener())
  }
}

export function subscribeActivityInboxOpen(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function readActivityInboxOpen(): boolean {
  return openCount > 0
}
