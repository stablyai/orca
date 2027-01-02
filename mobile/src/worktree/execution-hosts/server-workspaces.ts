import * as z from 'zod'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import type { MobileRelayHost } from '#shared/remote-runtime/relay/mobile-relay-hosts-contract'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { ReadCrossedReconnectError } from '../../query/host-query-errors'
import { hostConnectionEpoch } from '../../query/host-status-query'
import { readViewBase } from '../../query/host-read-client'
import { relayHostsFeed } from './relay-hosts-feed'
import { isPairingRefusedReason } from '#shared/remote-runtime/host-status/runtime-host-status'
import {
  relayHostWorktreeSnapshotRead,
  relayHostWorktreesRead
} from './server-workspace-operations'
import {
  WorktreeCatalogSnapshotClient,
  type WorktreeCatalogRequest,
  type WorktreeCatalogRows
} from '../catalog/worktree-catalog-snapshot-client'
import { withoutEmptyChats } from '../row-presentation/worktree-host-row-identity'
import type { Worktree } from '../workspace-list/workspace-list-types'
import { acceptedRowWrites } from '../catalog/accepted-row-writes'
import { areWorktreeListsEqual } from '../catalog/worktree-list-snapshot'

export type ServerWorkspaces = {
  hosts: readonly (MobileRelayHost & { rowReturn?: number })[]
  worktrees: readonly Worktree[]
  /** The last row write this phone had accepted when each server's rows were asked for. */
  writesSeen?: Readonly<Record<string, number>>
  /** Servers this phone paired with directly when this was read: a restored reply hides them until
   *  the relay list is read again, so they never flash under the desktop on launch. */
  hiddenHostIds?: readonly string[]
  /** Servers a shown value leaves out because their rows list under this phone's own pairing. */
  unlistedHostIds?: readonly string[]
  /** A directly paired copy still makes its installation ambiguous for lineage. */
  lineageHosts?: readonly MobileRelayHost[]
}

export const NO_SERVER_WORKSPACES: ServerWorkspaces = { hosts: [], worktrees: [] }

export function withServerHosts<Value>(
  desktop: ReadonlyMap<ExecutionHostId, Value>,
  hosts: readonly MobileRelayHost[],
  read: (host: MobileRelayHost) => Value
): ReadonlyMap<ExecutionHostId, Value> {
  if (hosts.length === 0) {
    return desktop
  }
  const merged = new Map(desktop)
  for (const host of hosts) {
    merged.set(host.hostId, read(host))
  }
  return merged
}

function serverRowSchema(hostId: ExecutionHostId) {
  return z.custom<Worktree>(
    (row) =>
      typeof row === 'object' &&
      row !== null &&
      'hostId' in row &&
      row.hostId === hostId &&
      'worktreeId' in row &&
      typeof row.worktreeId === 'string' &&
      'repoId' in row &&
      typeof row.repoId === 'string'
  )
}

// A desktop without server-row deltas gets only the host id: its params are strict.
function serverCatalogRequest(
  hostId: ExecutionHostId,
  owner: ServerRowSnapshots
): WorktreeCatalogRequest {
  return async (client, snapshot) => {
    const retry = owner.deltas && owner.takeRetry(client, hostId)
    const reply = owner.deltas
      ? relayHostWorktreeSnapshotRead.interpret(
          await relayHostWorktreeSnapshotRead.request(client, {
            hostId,
            ...snapshot,
            ...(retry ? { retryTooLarge: true } : {})
          })
        )
      : relayHostWorktreesRead.interpret(await relayHostWorktreesRead.request(client, { hostId }))
    if (reply.accepted) {
      owner.noteTooLarge(client, hostId, 'tooLarge' in reply.value && reply.value.tooLarge === true)
    }
    return reply.accepted
      ? { accepted: true, value: reply.value, runtimeId: reply.value.relayRuntimeId }
      : { accepted: false, code: 'request_failed' }
  }
}

// Servers each connection's desktop last answered too large for one reply; Home and the host screen share it.
const tooLargeByConnection = new WeakMap<RpcClient, Set<ExecutionHostId>>()

/** Per-server catalog snapshots; row deltas only when the desktop advertises them. */
export class ServerRowSnapshots {
  // Per client, so a slow read on a replaced client can never take a snapshot back from the new one.
  private readonly byClient = new WeakMap<
    RpcClient,
    Map<ExecutionHostId, WorktreeCatalogSnapshotClient>
  >()
  // Per connection (a query's fail-fast view keys as its base client): servers whose next read retries.
  private readonly retryRequested = new WeakSet<RpcClient>()
  private readonly retrying = new WeakMap<RpcClient, Set<ExecutionHostId>>()

  constructor(readonly deltas: boolean) {}

  /** The desktop's last answer for this server: its rows do not fit one reply, so it no longer reads them. */
  isTooLarge(client: RpcClient, hostId: ExecutionHostId): boolean {
    return tooLargeByConnection.get(readViewBase(client))?.has(hostId) === true
  }

  /** The servers this connection's desktop last answered too large, on Home or the host screen. */
  tooLargeHostIds(client: RpcClient): ExecutionHostId[] {
    return [...(tooLargeByConnection.get(readViewBase(client)) ?? [])]
  }

  /**
   * The next read of every server asks its desktop to read one it marked too large once more. Only for a
   * desktop advertising MOBILE_RELAY_HOST_ROWS_TOO_LARGE_RUNTIME_CAPABILITY: other desktops' params are strict.
   */
  retryTooLarge(client: RpcClient): void {
    this.retryRequested.add(readViewBase(client))
  }

  takeRetry(client: RpcClient, hostId: ExecutionHostId): boolean {
    return this.retrying.get(readViewBase(client))?.delete(hostId) === true
  }

  noteTooLarge(client: RpcClient, hostId: ExecutionHostId, tooLarge: boolean): void {
    const connection = readViewBase(client)
    let marked = tooLargeByConnection.get(connection)
    if (tooLarge) {
      marked ??= new Set()
      marked.add(hostId)
      tooLargeByConnection.set(connection, marked)
    } else {
      marked?.delete(hostId)
    }
  }

  async read(client: RpcClient, hosts: readonly MobileRelayHost[]): Promise<(Worktree[] | null)[]> {
    this.retain(client, hosts)
    if (hosts.length === 0) {
      return []
    }
    if (this.retryRequested.delete(readViewBase(client))) {
      this.retrying.set(readViewBase(client), new Set(hosts.map((host) => host.hostId)))
    }
    const byHost = this.hostsOf(client)
    return Promise.all(
      hosts.map(async (host) => {
        const rows = await this.readHost(client, byHost, host.hostId)
        // Unlike a failed read, a server too large for one reply has no rows to keep showing.
        return rows?.worktrees ?? (this.isTooLarge(client, host.hostId) ? [] : null)
      })
    )
  }

  /** Drops snapshots for servers no longer listed by this client. */
  retain(client: RpcClient, hosts: readonly MobileRelayHost[]): void {
    const byHost = this.byClient.get(client)
    if (!byHost) {
      return
    }
    if (hosts.length === 0) {
      this.byClient.delete(client)
      return
    }
    const listed = new Set<ExecutionHostId>(hosts.map((host) => host.hostId))
    for (const hostId of byHost.keys()) {
      if (!listed.has(hostId)) {
        byHost.delete(hostId)
      }
    }
    if (byHost.size === 0) {
      this.byClient.delete(client)
    }
  }

  /** One server's rows, leaving the other servers' snapshots alone. */
  readOne(client: RpcClient, hostId: ExecutionHostId): Promise<WorktreeCatalogRows | null> {
    return this.readHost(client, this.hostsOf(client), hostId)
  }

  private hostsOf(client: RpcClient): Map<ExecutionHostId, WorktreeCatalogSnapshotClient> {
    let byHost = this.byClient.get(client)
    if (!byHost) {
      byHost = new Map()
      this.byClient.set(client, byHost)
    }
    return byHost
  }

  private async readHost(
    client: RpcClient,
    byHost: Map<ExecutionHostId, WorktreeCatalogSnapshotClient>,
    hostId: ExecutionHostId
  ): Promise<WorktreeCatalogRows | null> {
    let snapshots = byHost.get(hostId)
    if (!snapshots) {
      snapshots = new WorktreeCatalogSnapshotClient(serverCatalogRequest(hostId, this))
      byHost.set(hostId, snapshots)
    }
    try {
      const snapshot = await snapshots.read(client, hostId)
      if (!snapshot) {
        return null
      }
      const schema = serverRowSchema(hostId)
      return {
        runtimeId: snapshot.runtimeId,
        worktrees: snapshot.worktrees.flatMap((row) => {
          const parsed = schema.safeParse(row)
          return parsed.success ? [parsed.data] : []
        })
      }
    } catch {
      return null
    }
  }
}

export type FetchedServerWorkspaces = {
  writesSeen: number
  hosts: readonly MobileRelayHost[]
  rows: readonly (readonly Worktree[] | null)[]
  hiddenHostIds: readonly string[]
}

export async function fetchServerWorkspaces(
  client: RpcClient,
  snapshots: ServerRowSnapshots
): Promise<FetchedServerWorkspaces | null> {
  const writesSeen = acceptedRowWrites()
  // Every server: an open folder route resolves members on one this phone also pairs with directly.
  const feed = relayHostsFeed(client)
  const epoch = hostConnectionEpoch(client)
  const hosts = await feed.readAll()
  if (!hosts) {
    return null
  }
  const listed = new Set<string>((feed.getSnapshot() ?? hosts).map((host) => host.hostId))
  const hiddenHostIds = hosts.filter((host) => !listed.has(host.hostId)).map((host) => host.hostId)
  // A server may reconnect while a slower peer's rows are still in flight.
  const sent = hosts.map((host) => ({
    ...host,
    rowReturn: feed.getServerReturns(host.hostId)?.count
  }))
  const rows = await snapshots.read(client, hosts)
  if (epoch !== hostConnectionEpoch(client)) {
    throw new ReadCrossedReconnectError()
  }
  return { hosts: sent, rows, hiddenHostIds, writesSeen }
}

// Keep rows when their server read failed; drop them when the desktop drops the server or it refuses the pairing.
// Preserve identity on unchanged polls so consumers avoid rebuilding.
export function applyServerWorkspaces(
  previous: ServerWorkspaces,
  fetched: FetchedServerWorkspaces
): ServerWorkspaces {
  let previousByHost: Map<ExecutionHostId | undefined, Worktree[]> | undefined
  const previousRows = (hostId: ExecutionHostId): readonly Worktree[] => {
    if (previousByHost === undefined) {
      previousByHost = new Map()
      for (const row of previous.worktrees) {
        const host = row.hostId
        const rows = previousByHost.get(host)
        if (rows) {
          rows.push(row)
        } else {
          previousByHost.set(host, [row])
        }
      }
    }
    return previousByHost.get(hostId) ?? []
  }
  const readRows = fetched.hosts.map((host, index) =>
    isPairingRefusedReason(host.blockedReason) ? [] : fetched.rows[index]
  )
  const worktrees = fetched.hosts.flatMap((host, index) => {
    const rows = readRows[index]
    return rows && host.relay === 'ready' && host.sleepAwareEmptyChats
      ? rows
      : (rows ?? previousRows(host.hostId)).map(withoutEmptyChats)
  })
  // Keep hosts identity when only rows change; screens key their per-server clients on it.
  const hosts =
    JSON.stringify(fetched.hosts) === JSON.stringify(previous.hosts)
      ? previous.hosts
      : fetched.hosts
  const hiddenHostIds =
    fetched.hiddenHostIds.join('\n') === (previous.hiddenHostIds ?? []).join('\n')
      ? previous.hiddenHostIds
      : fetched.hiddenHostIds
  // Rows kept from an earlier read have seen no newer write.
  const writesSeen = Object.fromEntries(
    fetched.hosts.map(({ hostId }, index) => [
      hostId,
      readRows[index] ? fetched.writesSeen : (previous.writesSeen?.[hostId] ?? 0)
    ])
  )
  const unchanged =
    hosts === previous.hosts &&
    hiddenHostIds === previous.hiddenHostIds &&
    fetched.hosts.every(
      ({ hostId }) => writesSeen[hostId] === (previous.writesSeen?.[hostId] ?? 0)
    ) &&
    areWorktreeListsEqual(worktrees, previous.worktrees)
  return unchanged
    ? previous
    : { hosts, worktrees, writesSeen, ...(hiddenHostIds?.length ? { hiddenHostIds } : {}) }
}

// Per reply: the same reply and listing give the same rows, so a list does not rebuild every poll.
const listedByReply = new WeakMap<
  ServerWorkspaces,
  { listed: readonly MobileRelayHost[] | null; shown: ServerWorkspaces }
>()

/** Only servers a list shows: one this phone pairs with directly is listed under that pairing.
 *  Before this launch's relay list is read (`listed` null), the reply's own record decides. */
export function listedServerWorkspaces(
  workspaces: ServerWorkspaces,
  listed: readonly MobileRelayHost[] | null
): ServerWorkspaces {
  const kept = listedByReply.get(workspaces)
  if (kept && kept.listed === listed) {
    return kept.shown
  }
  const listedIds = listed === null ? null : new Set<string>(listed.map((host) => host.hostId))
  const hiddenIds = new Set<string>(workspaces.hiddenHostIds ?? [])
  const isShown = (hostId: string): boolean =>
    listedIds === null ? !hiddenIds.has(hostId) : listedIds.has(hostId)
  const unlistedIds = workspaces.hosts
    .filter((host) => !isShown(host.hostId))
    .map((host) => host.hostId)
  const shown =
    unlistedIds.length === 0
      ? workspaces
      : {
          hosts: workspaces.hosts.filter((host) => isShown(host.hostId)),
          worktrees: workspaces.worktrees.filter((row) => !row.hostId || isShown(row.hostId)),
          writesSeen: workspaces.writesSeen,
          unlistedHostIds: unlistedIds,
          lineageHosts: workspaces.hosts
        }
  listedByReply.set(workspaces, { listed, shown })
  return shown
}
