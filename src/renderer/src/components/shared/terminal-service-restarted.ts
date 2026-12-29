const listeners = new Set<() => void>()

export function subscribeTerminalServiceRestarted(listener: () => void): () => void {
  listeners.add(listener)
  return () => void listeners.delete(listener)
}

export function notifyTerminalServiceRestarted(): void {
  for (const listener of listeners) {
    listener()
  }
}
