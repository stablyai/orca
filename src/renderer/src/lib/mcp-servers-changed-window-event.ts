import {
  normalizeExecutionHostId,
  type ExecutionHostId
} from '../../../shared/execution-host/execution-host'
import { hostWindowEvent } from './host-window-event'

/** A host's MCP server list changed (another window, a phone or the CLI edited it), so its pages re-read. */
const mcpServersChanged = hostWindowEvent('orca:mcp-servers-changed')

export const emitMcpServersChangedWindowEvent = mcpServersChanged.emit
export const onMcpServersChanged = mcpServersChanged.on

const STALE_SESSIONS_EVENT = 'orca:mcp-stale-sessions-restarted'
const STALE_SESSIONS_CHANNEL = 'orca:mcp-stale-sessions-restarted'
const mcpStaleSessionsRestarted = hostWindowEvent(STALE_SESSIONS_EVENT)

let staleSessionsChannel: BroadcastChannel | null | undefined

function getStaleSessionsChannel(): BroadcastChannel | null {
  if (staleSessionsChannel !== undefined) {
    return staleSessionsChannel
  }
  if (typeof BroadcastChannel === 'undefined') {
    staleSessionsChannel = null
    return null
  }
  try {
    staleSessionsChannel = new BroadcastChannel(STALE_SESSIONS_CHANNEL)
  } catch {
    staleSessionsChannel = null
  }
  return staleSessionsChannel
}

/** Notifies this window and sibling desktop windows that stale MCP sessions were restarted on `hostId`. */
export function emitMcpStaleSessionsRestartedEvent(hostId: ExecutionHostId): void {
  mcpStaleSessionsRestarted.emit(hostId)
  try {
    getStaleSessionsChannel()?.postMessage({ hostId })
  } catch {
    // Ignore broadcast failures on closed/unsupported channels.
  }
}

export function onMcpStaleSessionsRestarted(
  listener: () => void,
  hostId: ExecutionHostId
): () => void {
  const stopLocal = mcpStaleSessionsRestarted.on(listener, hostId)
  const channel = getStaleSessionsChannel()
  if (!channel) {
    return stopLocal
  }
  const onMessage = (event: MessageEvent): void => {
    const data: unknown = event.data
    if (
      data &&
      typeof data === 'object' &&
      'hostId' in data &&
      typeof data.hostId === 'string' &&
      normalizeExecutionHostId(data.hostId) === hostId
    ) {
      listener()
    }
  }
  channel.addEventListener('message', onMessage)
  return () => {
    stopLocal()
    channel.removeEventListener('message', onMessage)
  }
}
