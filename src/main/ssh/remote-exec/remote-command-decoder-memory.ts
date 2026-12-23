// Remember missing decoders across reconnect by target id; transports without ids use object identity.
const targetsWithoutCommandDecoder = new Set<string>()
const transportsWithoutCommandDecoder = new WeakSet<object>()

function commandDecoderTargetId(conn: object): string | null {
  if (!('getTarget' in conn) || typeof conn.getTarget !== 'function') {
    return null
  }
  const target: unknown = conn.getTarget()
  return typeof target === 'object' &&
    target !== null &&
    'id' in target &&
    typeof target.id === 'string'
    ? target.id
    : null
}

export function lacksCommandDecoder(conn: object): boolean {
  const id = commandDecoderTargetId(conn)
  return id === null
    ? transportsWithoutCommandDecoder.has(conn)
    : targetsWithoutCommandDecoder.has(id)
}

export function rememberLacksCommandDecoder(conn: object): void {
  const id = commandDecoderTargetId(conn)
  if (id === null) {
    transportsWithoutCommandDecoder.add(conn)
  } else {
    targetsWithoutCommandDecoder.add(id)
  }
}

export function forgetTargetCommandDecoder(targetId: string): void {
  targetsWithoutCommandDecoder.delete(targetId)
}
