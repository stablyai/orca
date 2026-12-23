import {
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId,
  type ExecutionHostId
} from '../../../src/shared/execution-host/execution-host'
import type { BridgeInitRoute } from '../mobile-web-shell/bridge/protocol/bridge-init-route'
import { shellScreenRouteKey } from '../mobile-web-shell/routing/shell-screen-route'
import { HOST_GROUP_ROUTE, type HostStackRouteTarget } from '../navigation/host-stack-navigation'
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

/** Strict group-route executionHost parser: absent/empty/local selects the desktop, and so does `ssh:`
 *  because the paired desktop drives SSH workspaces and owns their rooms (workspace routes carry it on
 *  every push); a value that is not a host (e.g. `invalid`) is rejected rather than falling back. */
export function parseGroupRouteExecutionHost(
  raw: string | string[] | undefined
): ParsedGroupRouteExecutionHost {
  const value = firstParam(raw).trim()
  if (value === '' || value === LOCAL_EXECUTION_HOST_ID) {
    return { kind: 'local', executionHost: undefined }
  }
  const parsed = parseExecutionHostId(value)
  return parsed?.kind === 'runtime'
    ? { kind: 'runtime', executionHost: parsed.id }
    : parsed?.kind === 'ssh'
      ? { kind: 'local', executionHost: undefined }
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
  threadId?: string
): string {
  const base = `/h/${encodeURIComponent(pairedHostId)}/group/${encodeURIComponent(groupId)}${
    threadId ? `?threadId=${encodeURIComponent(threadId)}` : ''
  }`
  return executionHost && executionHost !== LOCAL_EXECUTION_HOST_ID
    ? workspaceRouteHref(base, executionHost)
    : base
}

/** The room screen's identity: a new open of the room on show reloads its page on the place it names. */
export function botGroupScreenKey(route: BridgeInitRoute, roomOpen: string): string {
  const key = shellScreenRouteKey(route)
  return roomOpen === '' ? key : `${key}#${roomOpen}`
}

/** The room as a host stack route, for opens that put the computer's screen under it as a chat's do. */
export function botGroupRouteTarget(
  pairedHostId: string,
  groupId: string,
  executionHost?: ExecutionHostId,
  threadId?: string
): HostStackRouteTarget {
  return {
    name: HOST_GROUP_ROUTE,
    params: {
      hostId: pairedHostId,
      groupId,
      ...(threadId ? { threadId } : {}),
      ...(executionHost && executionHost !== LOCAL_EXECUTION_HOST_ID ? { executionHost } : {})
    }
  }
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
