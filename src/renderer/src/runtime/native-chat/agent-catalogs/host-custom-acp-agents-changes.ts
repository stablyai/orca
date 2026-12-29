const listeners = new Set<(environmentId: string) => void>()

/** A paired host's custom ACP agents may have changed, so its agent list should be reread. */
export function onHostCustomAcpAgentsChanged(
  listener: (environmentId: string) => void
): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function emitHostCustomAcpAgentsChanged(environmentId: string): void {
  for (const listener of listeners) {
    listener(environmentId)
  }
}
