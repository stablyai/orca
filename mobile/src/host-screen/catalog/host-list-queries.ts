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
import { hostQueryKey } from '../../query/host-query-key'
import { readViewBase } from '../../query/host-read-client'
import { pageConnectionStamp } from '../../worktree/catalog/worktree-page-capability'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import {
  applyServerWorkspaces,
  fetchServerWorkspaces,
  NO_SERVER_WORKSPACES,
  ServerRowSnapshots,
  type ServerWorkspaces
} from '../../worktree/execution-hosts/server-workspaces'
import {
  HOST_LIST_TARGET,
  HOST_LIST_POLL_MS,
  NO_HOST_LIST_INPUT,
  hostWorktreeCatalogQuery,
  storedWorktreeRow,
  withoutAgentState
} from './host-worktree-catalog-query'
export {
  HOST_LIST_TARGET,
  HOST_LIST_POLL_MS,
  HOST_LIST_BACKSTOP_POLL_MS,
  NO_HOST_LIST_INPUT,
  cachedHostWorktrees,
  homeWorktreeCountsKey,
  HOME_WORKTREE_COUNTS_FAMILY,
  hostWorktreeCatalogKey,
  hostWorktreeCatalogQuery
} from './host-worktree-catalog-query'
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

const storedRelayHostSchema = z.looseObject({
  hostId: z.string().startsWith('runtime:'),
  label: z.string(),
  health: z.string(),
  relay: z.string()
})

const serverRowSnapshots = {
  deltas: new ServerRowSnapshots(true),
  full: new ServerRowSnapshots(false)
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
    const snapshots = input.deltas ? serverRowSnapshots.deltas : serverRowSnapshots.full
    const fetched = await fetchServerWorkspaces(client, snapshots)
    const held = previous ?? NO_SERVER_WORKSPACES
    return fetched ? applyServerWorkspaces(held, fetched) : held
  },
  staleTime: HOST_LIST_POLL_MS,
  gcTime: 30 * 60_000,
  refetchOnWindowFocus: true,
  signal: { events: ['worktreesChanged', 'reposChanged'], floorMs: HOST_LIST_POLL_MS },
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
  authority?: string
  catalog: HostRepoCatalogRow[]
  repoIconIds: Readonly<Record<string, string>>
}

export function hostRepoCatalogAuthority(client: RpcClient): string | undefined {
  return readViewBase(client).getShellHostStatus
    ? pageConnectionStamp(client, { afterSnapshotId: null })
    : undefined
}

async function readHostRepoCatalog(
  client: RpcClient,
  previous: HostRepoCatalog | undefined
): Promise<HostRepoCatalog> {
  const authority = hostRepoCatalogAuthority(client)
  const held = previous?.snapshotId && previous.authority === authority ? previous : undefined
  const params = { afterSnapshotId: held?.snapshotId ?? null }
  const reply = await settledMetadataReply(() =>
    hostRepoCatalogSnapshotRead.request(client, params)
  )
  if (authority && pageConnectionStamp(client, params) !== authority) {
    throw new Error('repo.list connection changed')
  }
  const repos = reply && hostRepoCatalogSnapshotRead.interpret(reply)
  if (!repos?.accepted) {
    throw new Error('repo.list unavailable')
  }
  const { value } = repos
  if (value.kind === 'catalog') {
    return {
      snapshotId: value.snapshotId,
      ...(authority ? { authority } : {}),
      catalog: value.repos,
      repoIconIds: value.repoIconIds
    }
  }
  // An unchanged reply for a token the cache no longer holds asks again in full.
  if (!held) {
    throw new Error('repo.list baseline unavailable')
  }
  return value.snapshotId === held.snapshotId ? held : readHostRepoCatalog(client, undefined)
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
    }),
    strip: ({ snapshotId, catalog, repoIconIds }) => ({ snapshotId, catalog, repoIconIds })
  }
})

// A relayed server's repo changes are not signalled to the phone, so its read holds no event stream.
export const relayedHostRepoCatalogQuery = { ...hostRepoCatalogQuery, signal: undefined }

/** Host badges are read only for mixed-host or SSH catalogs. */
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

export const hostRepoCatalogKey = (hostId: string) =>
  hostQueryKey(hostId, hostRepoCatalogQuery.family, HOST_LIST_TARGET, NO_HOST_LIST_INPUT)

/** The host's repo.list rows as this JS world last read them, or null. */
export function cachedHostRepos<Repo>(
  queryClient: QueryClient,
  hostId: string | undefined
): Repo[] | null {
  const cached = hostId
    ? queryClient.getQueryData<HostRepoCatalog>(hostRepoCatalogKey(hostId))
    : undefined
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: repo.list rows are the host's Repo records, and the form's repo type is a view of their fields, as listHostRepos reads them.
  return cached ? (cached.catalog as unknown as Repo[]) : null
}
