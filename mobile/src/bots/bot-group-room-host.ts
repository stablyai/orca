import {
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId,
  type ExecutionHostId
} from '../../../src/shared/execution-host/execution-host'
import { firstParam } from '../navigation/route-param-reader'
import { workspaceRouteHref } from '../navigation/workspace-execution-host'
import type { ConnectionState } from '../transport/connection/connection-state'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { rpcClientForExecutionHost } from '../worktree/execution-hosts/execution-host-scoped-rpc-client'

/** The room a route names: the computer that reaches it, the server it runs on, and the group. */
export type BotGroupRoomPlace = {
  pairedHostId: string
  groupId: string
  /** The server a `runtime:` room runs on; absent for the paired computer's own rooms. */
  executionHost: ExecutionHostId | undefined
}

export type ParsedGroupRouteExecutionHost =
  | { kind: 'local'; executionHost: undefined }
  | { kind: 'runtime'; executionHost: ExecutionHostId }
  | { kind: 'invalid' }

/** Strict group-route executionHost parser: absent/empty/local selects the desktop, as does `ssh:`, whose
 *  workspaces the desktop drives; a value that names no host is rejected rather than falling back. */
export function parseGroupRouteExecutionHost(
  raw: string | string[] | undefined
): ParsedGroupRouteExecutionHost {
  const value = firstParam(raw).trim()
  if (value === '' || value === LOCAL_EXECUTION_HOST_ID) {
    return { kind: 'local', executionHost: undefined }
  }
  const parsed = parseExecutionHostId(value)
  if (parsed?.kind === 'ssh') {
    return { kind: 'local', executionHost: undefined }
  }
  return parsed?.kind === 'runtime'
    ? { kind: 'runtime', executionHost: parsed.id }
    : { kind: 'invalid' }
}

/** A room keeps its transcript until a different room or a different computer is opened. */
export function botGroupRoomKey(place: BotGroupRoomPlace): string {
  return `${place.pairedHostId}:${place.executionHost ?? ''}:${place.groupId}`
}

/** Route href for a group room; relayed rooms ride `executionHost` like workspace routes. */
export function botGroupRouteHref(
  pairedHostId: string,
  groupId: string,
  executionHost?: ExecutionHostId,
  threadId?: string,
  postId?: string
): string {
  const query = [
    ...(threadId ? [`threadId=${encodeURIComponent(threadId)}`] : []),
    ...(postId ? [`postId=${encodeURIComponent(postId)}`] : [])
  ].join('&')
  const base = `/h/${encodeURIComponent(pairedHostId)}/group/${encodeURIComponent(groupId)}${
    query ? `?${query}` : ''
  }`
  return executionHost && executionHost !== LOCAL_EXECUTION_HOST_ID
    ? workspaceRouteHref(base, executionHost)
    : base
}

/** The client the room reads and writes through: the paired computer's, scoped to the server it
 *  relays. Null when the server is unreachable; the paired client must never run its calls. */
export function botGroupRoomClient(args: {
  paired: RpcClient | null
  state: ConnectionState
  place: BotGroupRoomPlace
  desktopCapabilities: readonly string[]
}): RpcClient | null {
  const { paired, state, place, desktopCapabilities } = args
  if (!paired || state !== 'connected') {
    return null
  }
  return rpcClientForExecutionHost(paired, desktopCapabilities, place.executionHost)
}
