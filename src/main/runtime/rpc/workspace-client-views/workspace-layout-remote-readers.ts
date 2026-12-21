const readers = new WeakMap<object, Map<string, number>>()

export function retainRemoteLayoutReader(
  runtime: object,
  connectionId: string | undefined,
  windowKey?: string
): () => void {
  if (connectionId === undefined || windowKey !== undefined) {
    return () => {}
  }
  let connections = readers.get(runtime)
  if (!connections) {
    connections = new Map()
    readers.set(runtime, connections)
  }
  connections.set(connectionId, (connections.get(connectionId) ?? 0) + 1)
  let released = false
  return () => {
    if (released) {
      return
    }
    released = true
    const remaining = (connections.get(connectionId) ?? 1) - 1
    if (remaining > 0) {
      connections.set(connectionId, remaining)
    } else {
      connections.delete(connectionId)
    }
  }
}

export function hasRemoteLayoutReader(runtime: object, connectionId?: string): boolean {
  return connectionId !== undefined && readers.get(runtime)?.has(connectionId) === true
}
