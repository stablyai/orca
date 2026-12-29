// Every time a socket to a paired server becomes ready (shared control or a request socket, on the
// desktop or a headless host), its listeners hear the server's environment id. Work that only goes
// out on a ready connection waits on this, so it never dials or wakes an idle server itself.
const listeners = new Set<(environmentId: string) => void>()

export function noteRemoteRuntimeConnectionReady(environmentId: string): void {
  for (const listener of listeners) {
    listener(environmentId)
  }
}

export function onRemoteRuntimeConnectionReady(
  listener: (environmentId: string) => void
): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}
