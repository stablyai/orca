import * as z from 'zod'
import type { ExecutionHostId } from '../../../../src/shared/execution-host/execution-host'
import type { MobileRelayHost } from '../../../../src/shared/remote-runtime/relay/mobile-relay-hosts-contract'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { relayHostsFeed } from './relay-hosts-feed'
import {
  relayHostWorktreeSnapshotRead,
  relayHostWorktreesRead
} from './server-workspace-operations'
import {
  WorktreeCatalogSnapshotClient,
  type WorktreeCatalogRequest
} from '../catalog/worktree-catalog-snapshot-client'
import type { Worktree } from '../workspace-list/workspace-list-types'
import { areWorktreeListsEqual } from '../catalog/worktree-list-snapshot'

export type ServerWorkspaces = {
  hosts: readonly MobileRelayHost[]
  worktrees: readonly Worktree[]
  /** Servers this phone paired with directly when this was read: a restored reply hides them until
   *  the relay list is read again, so they never flash under the desktop on launch. */
  hiddenHostIds?: readonly string[]
  /** Servers a shown value leaves out because their rows list under this phone's own pairing. */
  unlistedHostIds?: readonly string[]
  /** Every relayed server, unlisted ones too: their bots (and only their bot homes' rows) still
   *  list under this host. */
  relayedHosts?: readonly MobileRelayHost[]
}

/** The relayed servers whose bots this host lists: every one, even one whose workspaces list under
 *  this phone's own pairing with it, so a server's bots show inline under each host relaying it. */
export function botServerHosts(workspaces: ServerWorkspaces): readonly MobileRelayHost[] {
  return workspaces.relayedHosts ?? workspaces.hosts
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
function serverCatalogRequest(hostId: ExecutionHostId, deltas: boolean): WorktreeCatalogRequest {
  return async (client, snapshot) => {
    const reply = deltas
      ? relayHostWorktreeSnapshotRead.interpret(
          await relayHostWorktreeSnapshotRead.request(client, { hostId, ...snapshot })
        )
      : relayHostWorktreesRead.interpret(await relayHostWorktreesRead.request(client, { hostId }))
    return reply.accepted
      ? { accepted: true, value: reply.value }
      : { accepted: false, code: 'request_failed' }
  }
}

/** Per-server catalog snapshots; row deltas only when the desktop advertises them. */
export class ServerRowSnapshots {
  // Per client, so a slow read on a replaced client can never take a snapshot back from the new one.
  private readonly byClient = new WeakMap<
    RpcClient,
    Map<ExecutionHostId, WorktreeCatalogSnapshotClient>
  >()

  constructor(readonly deltas: boolean) {}

  async read(client: RpcClient, hosts: readonly MobileRelayHost[]): Promise<(Worktree[] | null)[]> {
    this.retain(client, hosts)
    if (hosts.length === 0) {
      return []
    }
    const byHost = this.hostsOf(client)
    return Promise.all(hosts.map((host) => this.readHost(client, byHost, host.hostId)))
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
  readOne(client: RpcClient, hostId: ExecutionHostId): Promise<Worktree[] | null> {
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
  ): Promise<Worktree[] | null> {
    let snapshots = byHost.get(hostId)
    if (!snapshots) {
      snapshots = new WorktreeCatalogSnapshotClient(serverCatalogRequest(hostId, this.deltas))
      byHost.set(hostId, snapshots)
    }
    try {
      const rows = await snapshots.read(client, hostId)
      const schema = serverRowSchema(hostId)
      return (
        rows?.flatMap((row) => {
          const parsed = schema.safeParse(row)
          return parsed.success ? [parsed.data] : []
        }) ?? null
      )
    } catch {
      return null
    }
  }
}

export type FetchedServerWorkspaces = {
  hosts: readonly MobileRelayHost[]
  rows: readonly (readonly Worktree[] | null)[]
  hiddenHostIds: readonly string[]
}

export async function fetchServerWorkspaces(
  client: RpcClient,
  snapshots: ServerRowSnapshots
): Promise<FetchedServerWorkspaces | null> {
  // Every server: an open folder route resolves members on one this phone also pairs with directly.
  const feed = relayHostsFeed(client)
  const hosts = await feed.readAll()
  if (!hosts) {
    return null
  }
  const listed = new Set<string>((feed.getSnapshot() ?? hosts).map((host) => host.hostId))
  const hiddenHostIds = hosts.filter((host) => !listed.has(host.hostId)).map((host) => host.hostId)
  return { hosts, rows: await snapshots.read(client, hosts), hiddenHostIds }
}

// Keep rows when their server read failed; drop them only when the desktop drops the server.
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
  const worktrees = fetched.hosts.flatMap(
    (host, index) => fetched.rows[index] ?? previousRows(host.hostId)
  )
  // Keep hosts identity when only rows change; screens key their per-server clients on it.
  const hosts =
    JSON.stringify(fetched.hosts) === JSON.stringify(previous.hosts)
      ? previous.hosts
      : fetched.hosts
  const hiddenHostIds =
    fetched.hiddenHostIds.join('\n') === (previous.hiddenHostIds ?? []).join('\n')
      ? previous.hiddenHostIds
      : fetched.hiddenHostIds
  const unchanged =
    hosts === previous.hosts &&
    hiddenHostIds === previous.hiddenHostIds &&
    areWorktreeListsEqual(worktrees, previous.worktrees)
  return unchanged
    ? previous
    : { hosts, worktrees, ...(hiddenHostIds?.length ? { hiddenHostIds } : {}) }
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
          // A bot's home stays: its Bots row claims it, so it never lists among the projects.
          worktrees: workspaces.worktrees.filter(
            (row) => !row.hostId || isShown(row.hostId) || row.botHome === true
          ),
          unlistedHostIds: unlistedIds,
          relayedHosts: workspaces.hosts
        }
  listedByReply.set(workspaces, { listed, shown })
  return shown
}
