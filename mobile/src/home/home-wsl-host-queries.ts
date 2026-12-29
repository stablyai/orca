import {
  MOBILE_RELAY_HOST_ROWS_CHANGED_EVENT_RUNTIME_CAPABILITY,
  MOBILE_RELAY_HOST_ROWS_SERVER_DELTA_RUNTIME_CAPABILITY,
  MOBILE_RELAY_HOST_ROWS_TOO_LARGE_RUNTIME_CAPABILITY,
  MOBILE_RELAY_HOST_WORKTREE_DELTAS_RUNTIME_CAPABILITY
} from '../../../src/shared/remote-runtime/relay/mobile-desktop-relay-contract'
import { THREAD_RECORDS_RUNTIME_CAPABILITY } from '../../../src/shared/remote-runtime/protocol/mobile-runtime-capabilities'
import { noteRowSnoozes } from '../agents/threads/thread-snooze-deadlines'
import type { NO_HOST_LIST_INPUT } from '../host-screen/catalog/host-list-queries'
import { defineHostQuery } from '../query/host-query'
import { ReadCrossedReconnectError } from '../query/host-query-errors'
import {
  decodeHostStatusReply,
  hostConnectionEpoch,
  readHostStatusReply
} from '../query/host-status-query'
import { relaysToServers } from '../worktree/execution-hosts/execution-host-scoped-rpc-client'
import { relayHostsFeed } from '../worktree/execution-hosts/relay-hosts-feed'
import { ServerRowSnapshots } from '../worktree/execution-hosts/server-workspaces'
import { acceptedDeletes } from '../worktree/catalog/accepted-deletes'
import {
  HOME_ROWS_TOO_LARGE,
  homeWslHosts,
  type HomeWslHostList,
  type HomeWslHostRows
} from './home-wsl-host-agents'

// Same pace as the workspace list's poll; a busy agent's notices can arrive many times a second.
export const HOME_WSL_REFRESH_FLOOR_MS = 3000

// Home's own snapshots (deltas only), so its single-host reads never prune the workspace list's.
const homeWslRowSnapshots = new ServerRowSnapshots(true)

/** A desktop's relayed hosts for Home, only from a desktop that announces their rows and sends deltas. */
export const homeWslHostsQuery = defineHostQuery<typeof NO_HOST_LIST_INPUT, HomeWslHostList>({
  family: 'relayHosts.homeWslHosts',
  fetch: async (client, _target, _input, previous) => {
    const epoch = hostConnectionEpoch(client)
    const status = await readHostStatusReply(client)
      .then((reply) => decodeHostStatusReply(reply)?.status ?? null)
      .catch(() => null)
    const capabilities = status?.capabilities ?? []
    const cheap =
      relaysToServers(client, capabilities) &&
      capabilities.includes(MOBILE_RELAY_HOST_ROWS_CHANGED_EVENT_RUNTIME_CAPABILITY) &&
      capabilities.includes(MOBILE_RELAY_HOST_WORKTREE_DELTAS_RUNTIME_CAPABILITY)
    const feed = cheap ? relayHostsFeed(client) : undefined
    let listed = feed ? await feed.read() : []
    // An idle desktop may never send another notice after a lost reply.
    if (
      feed &&
      listed === null &&
      client.getState() === 'connected' &&
      epoch === hostConnectionEpoch(client)
    ) {
      listed = await feed.read()
    }
    if (epoch !== hostConnectionEpoch(client)) {
      throw new ReadCrossedReconnectError()
    }
    const relaysThreads = capabilities.includes(THREAD_RECORDS_RUNTIME_CAPABILITY)
    const ownInstallationId = status?.hostDescriptor?.installationId
    if (
      listed === null &&
      ownInstallationId &&
      previous?.stores.ownInstallationId === ownInstallationId
    ) {
      return { ...previous, hasRoster: false, relaysThreads }
    }
    // Without an installation ID only this connection’s snapshot is safe. The feed clears it on disconnect.
    const available = listed ?? (!ownInstallationId ? feed?.getSnapshot() : null)
    if (!available) {
      return {
        hasRoster: false,
        available: [],
        stores: { ownInstallationId, servers: [] },
        relaysThreads
      }
    }
    // An older desktop re-reads a paired server's whole list per notice, or one too large for a reply,
    // so only its WSL hosts list.
    const servers =
      capabilities.includes(MOBILE_RELAY_HOST_ROWS_SERVER_DELTA_RUNTIME_CAPABILITY) &&
      capabilities.includes(MOBILE_RELAY_HOST_ROWS_TOO_LARGE_RUNTIME_CAPABILITY)
    const hosts = homeWslHosts(available, servers)
    homeWslRowSnapshots.retain(client, hosts)
    // Even a hidden or empty copy makes a parent installation ambiguous.
    const allHosts = listed && feed?.getAllSnapshot()
    return {
      hasRoster: allHosts != null,
      available: hosts,
      relaysThreads,
      stores: {
        ownInstallationId,
        servers: allHosts?.map(({ hostId, installationId }) => ({ hostId, installationId })) ?? []
      }
    }
  },
  staleTime: HOME_WSL_REFRESH_FLOOR_MS,
  gcTime: Infinity,
  refetchOnWindowFocus: true,
  signal: { events: ['relayHostsChanged'], floorMs: HOME_WSL_REFRESH_FLOOR_MS }
})

/** One WSL host's rows as a delta: read only after its notice, never again on focus alone. */
export const homeWslHostRowsQuery = defineHostQuery<typeof NO_HOST_LIST_INPUT, HomeWslHostRows>({
  family: 'relayHosts.homeWslHostRows',
  fetch: async (client, target, _input, _previous, { hostId }) => {
    const deletesSeen = acceptedDeletes()
    const rows = await homeWslRowSnapshots.readOne(client, target.exec)
    // The desktop answers this without reading the server; Home shows the server unavailable, not failed.
    if (rows === null && homeWslRowSnapshots.isTooLarge(client, target.exec)) {
      return HOME_ROWS_TOO_LARGE
    }
    // A failed read errors, so the query stays stale and retries while the last rows stay shown.
    if (rows === null) {
      throw new Error('The WSL host’s rows could not be read.')
    }
    noteRowSnoozes(hostId, target.exec, rows.worktrees)
    return { ...rows, deletesSeen }
  },
  // Fresh until its notice: one heard while Home was blurred marks it stale, so focus reads only then.
  staleTime: Infinity,
  gcTime: 30 * 60_000,
  refetchOnWindowFocus: true,
  signal: {
    events: ['relayHostRowsChanged'],
    floorMs: HOME_WSL_REFRESH_FLOOR_MS,
    matches: (event, target) =>
      event.type === 'relayHostRowsChanged' && event.hostId === target.exec
  }
})
