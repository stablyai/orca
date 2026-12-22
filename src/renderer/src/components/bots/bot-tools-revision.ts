let sequence = 0
let revision = 0
const listeners = new Set<() => void>()

export function nextToolsRevision(): number {
  sequence += 1
  return sequence
}

export function toolsRevision(): number {
  return revision
}

/** Tells every reader to look again; `changed` also drops what was read before. */
export function notifyToolReaders(): void {
  for (const listener of listeners) {
    listener()
  }
}

export function changed(): void {
  revision = nextToolsRevision()
  notifyToolReaders()
}

export function retryBotToolCheck(): void {
  changed()
}

export function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}
