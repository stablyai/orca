const listeners = new Set<() => void>()

export function subscribeTerminalServiceReachable(listener: () => void): () => void {
  listeners.add(listener)
  return () => void listeners.delete(listener)
}

export function notifyTerminalServiceReachable(): void {
  for (const listener of listeners) {
    listener()
  }
}
