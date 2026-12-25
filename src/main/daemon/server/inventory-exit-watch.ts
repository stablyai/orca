import {
  encodeNdjson,
  NDJSON_MAX_LINE_BYTES
} from '../../../shared/json-stream/main-process-ndjson-framer'
import type { InventorySessionExit } from '../protocol/daemon-rpc-contract'
import type { ConnectedDaemonClient } from './daemon-client-connections'

const watches = new WeakMap<ConnectedDaemonClient, Set<string>>()
const MAX_WATCHES = 8

export function startInventoryExitWatch(
  client: ConnectedDaemonClient | undefined,
  value: unknown
): string | undefined {
  if (
    !client?.authenticatedPairEstablished ||
    !client.streamSocket ||
    typeof value !== 'string' ||
    value.length < 1 ||
    value.length > 64
  ) {
    return undefined
  }
  const ids = watches.get(client) ?? new Set<string>()
  if (ids.size >= MAX_WATCHES && !ids.has(value)) {
    return undefined
  }
  ids.add(value)
  watches.set(client, ids)
  return value
}

export function stopInventoryExitWatch(
  client: ConnectedDaemonClient | undefined,
  value: unknown
): void {
  if (!client || typeof value !== 'string') {
    return
  }
  const ids = watches.get(client)
  ids?.delete(value)
  if (ids?.size === 0) {
    watches.delete(client)
  }
}

export function announceInventoryExit(
  clients: Iterable<ConnectedDaemonClient>,
  sessionId: string,
  incarnationId?: string
): void {
  for (const client of clients) {
    const ids = watches.get(client)
    if (!ids?.size) {
      continue
    }
    const socket = client.controlSocket
    const abortWatch = () => {
      watches.delete(client)
      socket.destroy()
    }
    // Exit and inventory must be ordered on the same wire, independent of PTY output backlogs.
    // A lost signal cannot leave an acknowledged observation apparently current.
    if (
      !client.streamSocket ||
      !socket.writable ||
      socket.writableLength >= NDJSON_MAX_LINE_BYTES
    ) {
      abortWatch()
      continue
    }
    const frame: InventorySessionExit = {
      type: 'inventorySessionExit',
      watchIds: [...ids],
      sessionId,
      incarnationId
    }
    try {
      socket.write(encodeNdjson(frame), (err) => {
        if (err) {
          abortWatch()
        }
      })
    } catch {
      abortWatch()
    }
  }
}
