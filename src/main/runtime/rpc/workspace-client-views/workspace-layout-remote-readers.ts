import type { RpcContext } from '../core'
import { isAgentRpcCaller } from '../callers/rpc-caller-identity'

const readers = new WeakMap<object, Map<string, number>>()

const readerKey = (connectionId: string, pairedDeviceId?: string): string =>
  pairedDeviceId === undefined ? `connection:${connectionId}` : `device:${pairedDeviceId}`

export function retainRemoteLayoutReader(
  runtime: object,
  connectionId: string | undefined,
  windowKey?: string,
  pairedDeviceId?: string
): () => void {
  if (connectionId === undefined || windowKey !== undefined) {
    return () => {}
  }
  const key = readerKey(connectionId, pairedDeviceId)
  let connections = readers.get(runtime)
  if (!connections) {
    connections = new Map()
    readers.set(runtime, connections)
  }
  connections.set(key, (connections.get(key) ?? 0) + 1)
  let released = false
  return () => {
    if (released) {
      return
    }
    released = true
    const remaining = (connections.get(key) ?? 1) - 1
    if (remaining > 0) {
      connections.set(key, remaining)
    } else {
      connections.delete(key)
    }
  }
}

export function hasRemoteLayoutReader(
  runtime: object,
  connectionId?: string,
  pairedDeviceId?: string
): boolean {
  return (
    connectionId !== undefined &&
    readers.get(runtime)?.has(readerKey(connectionId, pairedDeviceId)) === true
  )
}

/** Pairing scope selects a person's layout view independently of socket capabilities and readers. */
export function usesRemoteLayoutView(
  context: Pick<
    RpcContext,
    'runtime' | 'windowKey' | 'connectionId' | 'pairedDeviceId' | 'caller' | 'clientKind' | 'plugin'
  >
): boolean {
  if (
    context.windowKey !== undefined ||
    context.clientKind === 'mobile' ||
    context.plugin ||
    isAgentRpcCaller(context.caller)
  ) {
    return false
  }
  return (
    (context.caller?.kind === 'paired-device' && context.clientKind === 'runtime') ||
    (context.caller === undefined &&
      hasRemoteLayoutReader(context.runtime, context.connectionId, context.pairedDeviceId))
  )
}
