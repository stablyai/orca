import {
  MOBILE_RELAY_HOST_ROWS_CHANGED_EVENT_RUNTIME_CAPABILITY,
  MOBILE_RELAY_HOSTS_CHANGED_EVENT_RUNTIME_CAPABILITY
} from '../../../../src/shared/remote-runtime/relay/mobile-desktop-relay-contract'
import { WORKTREE_ROWS_CHANGED_EVENT_RUNTIME_CAPABILITY } from '../../../../src/shared/remote-runtime/protocol/worktree-runtime-capabilities'
import { useHostEventStreamReady } from '../../query/host-event-router'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import type { ServerWorkspaces } from '../../worktree/execution-hosts/server-workspaces'
import { HOST_LIST_BACKSTOP_POLL_MS, HOST_LIST_POLL_MS } from './host-list-queries'

type HostListPollBase = {
  paused: boolean
  connected: boolean
  hostStatusReadable: boolean
  hostStatusPending?: boolean
  hostCapabilities: readonly string[]
  eventStreamReady: boolean
}

type ServerWorkspacesPollInterval =
  | number
  | false
  | ((data: ServerWorkspaces | undefined) => number | false)

/** Poll cadence for a host list query: paused while hidden/modal/pending status, calm backstop when push is live. */
export function hostListPollIntervalMs(
  args: HostListPollBase & { pushCapability: string }
): number | false {
  if (args.paused || !args.connected || args.hostStatusPending) {
    return false
  }
  return args.hostStatusReadable &&
    args.eventStreamReady &&
    args.hostCapabilities.includes(args.pushCapability)
    ? HOST_LIST_BACKSTOP_POLL_MS
    : HOST_LIST_POLL_MS
}

/**
 * Relay server rows only relax to the 30s backstop when the desktop announces both host and row
 * changes AND every available relayed server advertises `rowChanges: true`; older servers stay on 3s.
 */
export function relayWorkspacesPollInterval(args: HostListPollBase): ServerWorkspacesPollInterval {
  if (args.paused || !args.connected || args.hostStatusPending) {
    return false
  }
  const desktopPushes =
    args.hostStatusReadable &&
    args.eventStreamReady &&
    args.hostCapabilities.includes(MOBILE_RELAY_HOST_ROWS_CHANGED_EVENT_RUNTIME_CAPABILITY) &&
    args.hostCapabilities.includes(MOBILE_RELAY_HOSTS_CHANGED_EVENT_RUNTIME_CAPABILITY)
  if (!desktopPushes) {
    return HOST_LIST_POLL_MS
  }
  return (data) =>
    data !== undefined &&
    data.hosts.every((host) => host.health !== 'available' || host.rowChanges === true)
      ? HOST_LIST_BACKSTOP_POLL_MS
      : HOST_LIST_POLL_MS
}

export function useHostCatalogPollIntervals(args: {
  hostId: string | undefined
  client: RpcClient | null
  connected: boolean
  paused: boolean
  hostStatusReadable: boolean
  hostStatusPending?: boolean
  hostCapabilities: readonly string[]
}): { catalogPollMs: number | false; serversPollMs: ServerWorkspacesPollInterval } {
  const eventStreamReady = useHostEventStreamReady(args.hostId, args.client)
  const base: HostListPollBase = {
    paused: args.paused,
    connected: args.connected,
    hostStatusReadable: args.hostStatusReadable,
    hostStatusPending: args.hostStatusPending,
    hostCapabilities: args.hostCapabilities,
    eventStreamReady
  }
  return {
    catalogPollMs: hostListPollIntervalMs({
      ...base,
      pushCapability: WORKTREE_ROWS_CHANGED_EVENT_RUNTIME_CAPABILITY
    }),
    serversPollMs: relayWorkspacesPollInterval(base)
  }
}

export function useRelayWorkspacesPollInterval(args: {
  hostId: string | undefined
  client: RpcClient | null
  connected: boolean
  paused: boolean
  hostStatusReadable: boolean
  hostStatusPending?: boolean
  hostCapabilities: readonly string[]
}): ServerWorkspacesPollInterval {
  const eventStreamReady = useHostEventStreamReady(args.hostId, args.client)
  return relayWorkspacesPollInterval({
    paused: args.paused,
    connected: args.connected,
    hostStatusReadable: args.hostStatusReadable,
    hostStatusPending: args.hostStatusPending,
    hostCapabilities: args.hostCapabilities,
    eventStreamReady
  })
}
