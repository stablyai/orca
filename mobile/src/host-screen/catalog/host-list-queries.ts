import * as z from 'zod'
import {
  getRepoExecutionHostId,
  parseExecutionHostId,
  type ExecutionHostId
} from '../../../../src/shared/execution-host/execution-host'
import { MOBILE_RELAY_HOST_WORKTREE_DELTAS_RUNTIME_CAPABILITY } from '../../../../src/shared/remote-runtime/relay/mobile-desktop-relay-contract'
import type { MobileRelayHost } from '../../../../src/shared/remote-runtime/relay/mobile-relay-hosts-contract'
import type { Query, QueryClient } from '@tanstack/react-query'
import { defineHostQuery } from '../../query/host-query'
import { hostQueryKey, hostScopeKey, type HostQueryTarget } from '../../query/host-query-key'
import { refetchHostQueryAfterInFlight } from '../../query/host-event-router'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import {
  applyServerWorkspaces,
  fetchServerWorkspaces,
  NO_SERVER_WORKSPACES,
  ServerRowSnapshots,
  type ServerWorkspaces
} from '../../worktree/execution-hosts/server-workspaces'
import { acceptedRowWrites } from '../../worktree/catalog/accepted-row-writes'
import {
  serverReadMark,
  settleServerProjectRemovals,
  withoutRemovedServerProjects
} from '../../worktree/execution-hosts/server-project-removals'
import {
  readWorktreeCatalogSnapshot,
  type WorktreeCatalogSnapshot
} from '../../worktree/catalog/worktree-catalog-snapshot-client'
import {
  emptyChatAgents,
  withoutEmptyChatRows
} from '../../worktree/row-presentation/worktree-host-row-identity'
import { workspaceActivityAt } from '../../worktree/workspace-list/workspace-activity'
import type { Worktree } from '../../worktree/workspace-list/workspace-list-types'
import {
  hostRepoCatalogRepos,
  hostRepoIconIdsSchema,
  hostSshTargetSummarySchema,
  type HostRepoCatalogRow
} from '../host-screen-reply-schema'
import { hostPlatformRead, hostRepoCatalogSnapshotRead } from '../host-screen-operations'
import { NODE_PLATFORM_NAMES } from '../../transport/connection/mobile-runtime-host-platform'
import {
  acceptedMetadata,
  readHostSshTargetLabels,
  settledMetadataReply
} from './host-ssh-target-labels-read'

// The host-wide lists: one per paired host, read on the desktop itself.
export const HOST_LIST_TARGET: HostQueryTarget = { exec: 'local' }
export const NO_HOST_LIST_INPUT = {}

// A visible list polls rows the host sends no notice for: all of them on older hosts (host-worktree-catalog).
export const HOST_LIST_POLL_MS = 3000
// With push notices live on the event stream, the poll only catches rare missed updates (terminal counts, unread).
export const HOST_LIST_BACKSTOP_POLL_MS = 30_000

// The fields every row the list draws carries; the rest are checked where they are read.
const storedWorktreeRowSchema = z.looseObject({
  worktreeId: z.string(),
  repoId: z.string(),
  repo: z.string(),
  branch: z.string(),
  displayName: z.string(),
  path: z.string(),
  liveTerminalCount: z.number(),
  hasAttachedPty: z.boolean(),
  unread: z.boolean(),
  isPinned: z.boolean(),
  linkedPR: z.looseObject({ number: z.number(), state: z.string() }).nullable()
})
// Older clients can persist new host fields. Drop stale chat icons without losing the offline list.
const storedWorktreeRow = z
  .custom<Worktree>((row) => storedWorktreeRowSchema.safeParse(row).success)
  .transform((row) => (row.emptyChatAgentTypes === undefined ? row : withoutAgentState(row)))
const storedRelayHostSchema = z.looseObject({
  hostId: z.string().startsWith('runtime:'),
  label: z.string(),
  health: z.string(),
  relay: z.string()
})

/** Agent attention (running, needs input) is only ever shown from a live read, so rows keep none on disk. */
function withoutAgentState(row: Worktree): Worktree {
  const {
    status: _status,
    workingMode: _workingMode,
    sidebarStatus: _sidebarStatus,
    hasHostSidebarActivity: _hasHostSidebarActivity,
    agents: _agents,
    emptyChatAgentTypes: _emptyChatAgentTypes,
    // Terminal output: never stored, and nothing on the page draws it.
    preview: _preview,
    lastOutputAt: _lastOutputAt,
    ...rest
  } = row
  const keptLine =
    row.agents?.length || emptyChatAgents(row)?.length
      ? 'agent'
      : workspaceActivityAt(row) !== null
        ? 'time'
        : row.keptLine
  return keptLine ? { ...rest, keptLine } : rest
}

/** `writesSeen`: the last accepted row write it was read after. */
type HostWorktreeCatalog = WorktreeCatalogSnapshot & { writesSeen?: number }

export const hostWorktreeCatalogQuery = defineHostQuery<
  typeof NO_HOST_LIST_INPUT,
  HostWorktreeCatalog
>({
  family: 'worktree.ps',
  fetch: async (client, _target, _input, previous) => {
    const writesSeen = acceptedRowWrites()
    const catalog: HostWorktreeCatalog = await readWorktreeCatalogSnapshot(client, previous)
    return (catalog.writesSeen ?? 0) === writesSeen ? catalog : { ...catalog, writesSeen }
  },
  staleTime: HOST_LIST_POLL_MS,
  gcTime: 30 * 60_000,
  // A hidden page reads nothing on change events; coming back reads what it missed.
  refetchOnWindowFocus: true,
  // Folder workspace changes publish reposChanged, and worktree.ps carries their rows.
  signal: {
    events: [
      'worktreesChanged',
      'reposChanged',
      'worktreeRowsChanged',
      'agentListChanged',
      'pullRequestChanged',
      'worktreeTerminalSleepState',
      'workspaceMetadataSet'
    ],
    floorMs: HOST_LIST_POLL_MS
  },
  persist: {
    version: 1,
    dataSchema: z.object({ snapshotId: z.null(), worktrees: z.array(storedWorktreeRow) }),
    // The snapshot id names rows with their agent state, so stored rows are never a delta base.
    strip: (data) => ({ snapshotId: null, worktrees: data.worktrees.map(withoutAgentState) })
  }
})

// Native Home's per-desktop counts (home-host-worktree-fetch.ts); keyed here so the page never loads Home's module.
export const HOME_WORKTREE_COUNTS_FAMILY = 'worktree.homeCounts'
export const homeWorktreeCountsKey = (hostId: string) =>
  hostQueryKey(hostId, HOME_WORKTREE_COUNTS_FAMILY, HOST_LIST_TARGET, NO_HOST_LIST_INPUT)

export const hostWorktreeCatalogKey = (hostId: string) =>
  hostQueryKey(hostId, hostWorktreeCatalogQuery.family, HOST_LIST_TARGET, NO_HOST_LIST_INPUT)

/** The host's catalog as this JS world last read it, or null; a copy, since screens may sort it in place. */
export function cachedHostCatalog(
  queryClient: QueryClient,
  hostId: string | undefined
): { worktrees: Worktree[]; writesSeen: number } | null {
  if (!hostId) {
    return null
  }
  const own = queryClient.getQueryData<HostWorktreeCatalog>(hostWorktreeCatalogKey(hostId))
  // Native Home's last read, for the wide layout's host list beside it; shown only, never a delta base.
  const home = queryClient.getQueryData<{ catalog?: WorktreeCatalogSnapshot; writesSeen?: number }>(
    homeWorktreeCountsKey(hostId)
  )
  const worktrees = (own ?? home?.catalog)?.worktrees
  return worktrees
    ? { worktrees: [...worktrees], writesSeen: (own ?? home)?.writesSeen ?? 0 }
    : null
}

const serverRowSnapshots = {
  deltas: new ServerRowSnapshots(true),
  full: new ServerRowSnapshots(false)
}

/**
 * The screen's next server read asks the desktop to read once more any server it marked too large for one
 * reply; returns the servers marked so before it.
 */
export function retryTooLargeServers(client: RpcClient): ExecutionHostId[] {
  serverRowSnapshots.deltas.retryTooLarge(client)
  return serverRowSnapshots.deltas.tooLargeHostIds(client)
}

/** The servers whose rows the desktop last answered too large for one reply. */
export function tooLargeServers(client: RpcClient): ExecutionHostId[] {
  return serverRowSnapshots.deltas.tooLargeHostIds(client)
}

/**
 * The server rows' input. Before the host's status is read it names the key a current desktop stores them
 * under, so they paint from the store: the page came from that desktop, which sends the deltas capability.
 */
export function hostServerWorkspacesInput(hostCapabilities: readonly string[] | null): {
  deltas: boolean
} {
  return {
    deltas: hostCapabilities?.includes(MOBILE_RELAY_HOST_WORKTREE_DELTAS_RUNTIME_CAPABILITY) ?? true
  }
}

// Workspaces on the servers this desktop relays to; a server whose read fails keeps its rows.
export const hostServerWorkspacesQuery = defineHostQuery<{ deltas: boolean }, ServerWorkspaces>({
  family: 'relayHosts.workspaces',
  fetch: async (client, _target, input, previous) => {
    // Taken with `previous`: a removal during the yield must still filter those rows.
    const readMark = serverReadMark()
    // Yield a microtask so relayHostsFeed processes relayHostsChanged before readAll() reads its snapshot.
    await Promise.resolve()
    const snapshots = input.deltas ? serverRowSnapshots.deltas : serverRowSnapshots.full
    const fetched = await fetchServerWorkspaces(client, snapshots)
    const held = withoutRemovedServerProjects(previous ?? NO_SERVER_WORKSPACES, readMark)
    if (fetched) {
      return applyServerWorkspaces(held, settleServerProjectRemovals(fetched, readMark))
    }
    const worktrees = withoutEmptyChatRows(held.worktrees)
    return worktrees === held.worktrees ? held : { ...held, worktrees }
  },
  staleTime: HOST_LIST_POLL_MS,
  gcTime: 30 * 60_000,
  refetchOnWindowFocus: true,
  signal: {
    events: ['worktreesChanged', 'reposChanged', 'relayHostRowsChanged', 'relayHostsChanged'],
    floorMs: HOST_LIST_POLL_MS
  },
  persist: {
    version: 1,
    dataSchema: z.object({
      hosts: z.array(
        z.custom<MobileRelayHost>((host) => storedRelayHostSchema.safeParse(host).success)
      ),
      worktrees: z.array(storedWorktreeRow),
      hiddenHostIds: z.array(z.string()).optional()
    }),
    strip: (data) => ({
      hosts: data.hosts,
      worktrees: data.worktrees.map(withoutAgentState),
      ...(data.hiddenHostIds?.length ? { hiddenHostIds: data.hiddenHostIds } : {})
    })
  }
})

export type HostRepoCatalog = {
  snapshotId: string | null
  catalog: HostRepoCatalogRow[]
  repoIconIds: Readonly<Record<string, string>>
}

async function readHostRepoCatalog(
  client: RpcClient,
  previous: HostRepoCatalog | undefined
): Promise<HostRepoCatalog> {
  const held = previous?.snapshotId ? previous : undefined
  const reply = await settledMetadataReply(() =>
    hostRepoCatalogSnapshotRead.request(client, { afterSnapshotId: held?.snapshotId ?? null })
  )
  const repos = reply && hostRepoCatalogSnapshotRead.interpret(reply)
  if (!repos?.accepted) {
    throw new Error('repo.list unavailable')
  }
  const { value } = repos
  if (value.kind === 'catalog') {
    return { snapshotId: value.snapshotId, catalog: value.repos, repoIconIds: value.repoIconIds }
  }
  // An unchanged reply for a token the cache no longer holds asks again in full.
  return value.snapshotId === held?.snapshotId ? held : readHostRepoCatalog(client, undefined)
}

export const hostRepoCatalogQuery = defineHostQuery<typeof NO_HOST_LIST_INPUT, HostRepoCatalog>({
  family: 'repo.list',
  fetch: (client, _target, _input, previous) => readHostRepoCatalog(client, previous),
  // Older hosts emit no reposChanged, so a visible list still re-reads once a minute.
  staleTime: 60_000,
  gcTime: 30 * 60_000,
  refetchOnWindowFocus: true,
  signal: { events: ['reposChanged'] },
  persist: {
    // 2: icon ids; a version-1 cache would hold a snapshot id without them.
    version: 2,
    dataSchema: z.object({
      snapshotId: z.string().nullable(),
      catalog: hostRepoCatalogRepos,
      repoIconIds: hostRepoIconIdsSchema
    })
  }
})

// A relayed server's repo changes are not signalled to the phone, so its read holds no event stream.
export const relayedHostRepoCatalogQuery = { ...hostRepoCatalogQuery, signal: undefined }

/** Whether the catalog alone calls for host badges: it has mixed hosts or SSH. */
export function catalogNeedsHostLabels(catalog: readonly HostRepoCatalogRow[]): boolean {
  // Count repos, not an id-keyed map: the same repo id may exist on two hosts.
  const hostIds = new Set(catalog.map((repo) => getRepoExecutionHostId(repo)))
  return hostIds.size > 1 || [...hostIds].some((id) => parseExecutionHostId(id)?.kind === 'ssh')
}

export type HostRepoLabels = {
  sshTargetSummaries: z.output<typeof hostSshTargetSummarySchema>[]
  // Entries rather than a Map, so the record can be stored.
  hostLabels: [ExecutionHostId, string][]
  platform: NodeJS.Platform | null
}

const storedHostLabelSchema = z.tuple([
  z.custom<ExecutionHostId>((id) => typeof id === 'string' && parseExecutionHostId(id) !== null),
  z.string()
])

export const hostRepoLabelsQuery = defineHostQuery<typeof NO_HOST_LIST_INPUT, HostRepoLabels>({
  family: 'repo.hostLabels',
  fetch: async (client) => {
    const [labels, platform] = await Promise.all([
      readHostSshTargetLabels(client),
      settledMetadataReply(() => hostPlatformRead.request(client))
    ])
    return {
      sshTargetSummaries: labels.sshTargetSummaries,
      hostLabels: [...labels.hostLabelById],
      platform: acceptedMetadata(platform, hostPlatformRead.interpret) ?? null
    }
  },
  staleTime: 60_000,
  gcTime: 30 * 60_000,
  refetchOnWindowFocus: true,
  // SSH health and the host's own label overrides.
  signal: { events: ['reposChanged', 'sshStateChanged'] },
  persist: {
    version: 1,
    dataSchema: z.object({
      sshTargetSummaries: z.array(hostSshTargetSummarySchema),
      hostLabels: z.array(storedHostLabelSchema),
      platform: z.enum(NODE_PLATFORM_NAMES).nullable()
    })
  }
})

// The host list's own reads, which pull to refresh repeats; project.sections lives with its hook.
const HOST_LIST_FAMILIES: readonly unknown[] = [
  hostWorktreeCatalogQuery.family,
  hostServerWorkspacesQuery.family,
  hostRepoCatalogQuery.family,
  hostRepoLabelsQuery.family,
  'project.sections'
]

export const isHostListQuery = (query: Query): boolean =>
  HOST_LIST_FAMILIES.includes(query.queryKey[2])

/** Server-row reads already out may predate a change, so their answer must not restore what it removed. */
export function refetchServerRowsAfterInFlight(queryClient: QueryClient, hostId: string): void {
  refetchHostFamiliesAfterInFlight(queryClient, hostId, [hostServerWorkspacesQuery.family])
}

/** Each of the host's reads in these families, after any read of it already out. */
export function refetchHostFamiliesAfterInFlight(
  queryClient: QueryClient,
  hostId: string,
  families: readonly unknown[]
): void {
  const reads = queryClient.getQueryCache().findAll({
    queryKey: hostScopeKey(hostId),
    predicate: (query) => families.includes(query.queryKey[2])
  })
  for (const query of reads) {
    refetchHostQueryAfterInFlight(queryClient, query)
  }
}

/** The host's repo.list rows as this JS world last read them, or null. */
export function cachedHostRepos<Repo>(
  queryClient: QueryClient,
  hostId: string | undefined
): Repo[] | null {
  const cached = hostId
    ? queryClient.getQueryData<HostRepoCatalog>(
        hostQueryKey(hostId, hostRepoCatalogQuery.family, HOST_LIST_TARGET, NO_HOST_LIST_INPUT)
      )
    : undefined
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: repo.list rows are the host's Repo records, and the form's repo type is a view of their fields, as listHostRepos reads them.
  return cached ? (cached.catalog as unknown as Repo[]) : null
}
