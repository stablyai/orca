import { isInventorySessionExit } from '../../protocol/inventory-session-exit-frame'
import { randomUUID } from 'node:crypto'
import type { DaemonClient } from '../../transport/client/daemon-client'
import type { ListSessionsResult } from '../../protocol/daemon-rpc-contract'
import type { SessionInfo } from '../../protocol/daemon-session-info'
import { daemonConnectionOrdinal } from './daemon-connection-ordinal'
import type {
  ConnectedSessionObservation,
  DaemonPtyInventoryObservation
} from './daemon-pty-inventory-observation'

export function observePtyInventory(
  client: DaemonClient,
  inventory: DaemonPtyInventoryObservation,
  signal: AbortSignal,
  validate: (rows: SessionInfo[]) => SessionInfo[]
): ConnectedSessionObservation {
  signal.throwIfAborted()
  const ordinal = daemonConnectionOrdinal(client)
  if (!client.isConnected() || ordinal === undefined) {
    throw new Error('Daemon connection is unavailable for session inventory')
  }
  const currentTransport = () => client.isConnected() && daemonConnectionOrdinal(client) === ordinal
  const pending = inventory.beginReadObservation()
  const watchId = randomUUID()
  const retired = new Map<string, Set<string | undefined>>()
  let confirmed = false
  let disposed = false
  // Arm before requesting the snapshot: an exit can precede its reply on the control connection.
  const offExit = client.onEvent((raw) => {
    const event = raw
    if (
      !currentTransport() ||
      !isInventorySessionExit(event) ||
      !event.watchIds.includes(watchId)
    ) {
      return
    }
    const incarnations = retired.get(event.sessionId) ?? new Set<string | undefined>()
    incarnations.add(event.incarnationId)
    retired.set(event.sessionId, incarnations)
  })
  const dispose = () => {
    if (disposed) {
      return
    }
    disposed = true
    offExit()
    offClosed()
    signal.removeEventListener('abort', dispose)
    inventory.end(pending)
    if (currentTransport()) {
      client.notify('stopInventoryExitWatch', { watchId })
    }
  }
  const offClosed = client.onConnectionClosed(() => queueMicrotask(dispose))
  signal.addEventListener('abort', dispose, { once: true })
  const sessions = (async () => {
    try {
      const result = await client.request<ListSessionsResult>(
        'listSessions',
        { exitWatchId: watchId },
        undefined,
        signal
      )
      if (!currentTransport()) {
        throw new Error('Daemon changed during session inventory')
      }
      confirmed = result.exitWatchId === watchId
      // An older daemon can list PTYs but cannot certify their lifetime across later awaits.
      if (!confirmed) {
        dispose()
      }
      return validate(result.sessions)
    } catch (error) {
      dispose()
      throw error
    }
  })()
  const isActive = () =>
    !disposed &&
    confirmed &&
    !signal.aborted &&
    currentTransport() &&
    inventory.isActiveObservation(pending)
  return {
    sessions,
    isActive,
    isCurrent: (row) => {
      const exits = retired.get(row.sessionId)
      const ended =
        exits &&
        (row.incarnationId === undefined || exits.has(row.incarnationId) || exits.has(undefined))
      return (
        isActive() &&
        !ended &&
        inventory.isCurrentObservation(pending, row.sessionId, row.incarnationId)
      )
    },
    dispose
  }
}
