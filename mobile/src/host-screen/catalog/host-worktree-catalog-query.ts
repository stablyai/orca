import * as z from 'zod'
import { Platform } from 'react-native'
import type { QueryClient } from '@tanstack/react-query'
import { defineHostQuery } from '../../query/host-query'
import { readViewBase } from '../../query/host-read-client'
import { hostQueryKey, type HostQueryTarget } from '../../query/host-query-key'
import {
  catalogDisplayRows,
  readWorktreeCatalogSnapshot,
  type WorktreeCatalogSnapshot
} from '../../worktree/catalog/worktree-catalog-snapshot-client'
import type { Worktree } from '../../worktree/workspace-list/workspace-list-types'
import { readHostedWorktreeCatalogSnapshot } from '../../worktree/catalog/worktree-catalog-page-read'
import { pageConnectionStamp } from '../../worktree/catalog/worktree-page-capability'
import {
  canAutomaticallyReadHostCatalog,
  hostWorktreeCatalogLoad
} from './host-worktree-catalog-load'
import {
  decideHostWorktreeCatalogRecord,
  withHostWorktreeCatalogHistory
} from './host-worktree-catalog-history'
import {
  hostedWorktreeCoverageSchema,
  listingHostScopeSchema
} from '../../worktree/catalog/hosted-worktree-catalog-listing'

// The host-wide lists: one per paired host, read on the desktop itself.
export const HOST_LIST_TARGET: HostQueryTarget = { exec: 'local' }
export const NO_HOST_LIST_INPUT = {}

// A visible list polls rows the host sends no notice for: all of them on older hosts (host-worktree-catalog).
export const HOST_LIST_POLL_MS = 3000
// With worktreeRowsChanged, the poll only catches what agent row notices miss (terminal counts, unread, PR badge).
export const HOST_LIST_BACKSTOP_POLL_MS = 10_000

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
export const storedWorktreeRow = z.custom<Worktree>(
  (row) => storedWorktreeRowSchema.safeParse(row).success
)
/** Agent attention (running, needs input) is only ever shown from a live read (K1), so rows keep none on disk. */
export function withoutAgentState(row: Worktree): Worktree {
  const {
    status: _status,
    workingMode: _workingMode,
    sidebarStatus: _sidebarStatus,
    hasHostSidebarActivity: _hasHostSidebarActivity,
    agents: _agents,
    // Terminal output: never stored, and nothing on the page draws it.
    preview: _preview,
    lastOutputAt: _lastOutputAt,
    ...rest
  } = row
  return rest
}

export const hostedHostWorktreeCatalogQuery = defineHostQuery<
  typeof NO_HOST_LIST_INPUT,
  WorktreeCatalogSnapshot
>({
  family: 'worktree.ps',
  fetch: async (client, target, _input, previous, read) => {
    const held = read.previousFromStore ? undefined : previous
    if (!readViewBase(client).getShellHostStatus) {
      return readWorktreeCatalogSnapshot(client, held, { signal: read.signal })
    }
    const load = hostWorktreeCatalogLoad(client, read.hostId).start(
      pageConnectionStamp(client),
      read.signal,
      read.fetchMeta
    )
    let admitted = false
    let failure: unknown
    try {
      const snapshot = await readHostedWorktreeCatalogSnapshot(
        client,
        load.fresh ? undefined : held,
        read.signal,
        {
          freshRetry: load.fresh,
          scope: JSON.stringify([read.hostId, target, 'host-list']),
          onAttempt: load.beginAttempt,
          onFirstPage: held || load.fresh ? undefined : load.paint
        }
      )
      admitted = !read.signal?.aborted
      return withHostWorktreeCatalogHistory(snapshot, previous)
    } catch (error) {
      failure = error
      throw error
    } finally {
      load.finish(admitted, failure)
    }
  },
  abortable: true,
  retry: false,
  // The live snapshot and its eligible history deliberately share one row array.
  structuralSharing: false,
  staleTime: HOST_LIST_POLL_MS,
  gcTime: 30 * 60_000,
  // A hidden page reads nothing on change events; coming back reads what it missed.
  canAutomaticallyRefetch: canAutomaticallyReadHostCatalog,
  // Folder workspace changes publish reposChanged, and worktree.ps carries their rows.
  signal: {
    events: ['worktreesChanged', 'reposChanged', 'worktreeRowsChanged'],
    floorMs: HOST_LIST_POLL_MS
  },
  persist: {
    version: 2,
    dataSchema: z
      .strictObject({
        snapshotId: z.null(),
        storedScope: z.string().min(1),
        worktrees: z.array(storedWorktreeRow).max(1500),
        listing: z.strictObject({
          mode: z.literal('paged'),
          enumerated: z.number().int().nonnegative(),
          totalCount: z.number().int().nonnegative(),
          truncated: z.literal(false),
          hostScope: listingHostScopeSchema.optional(),
          coverage: hostedWorktreeCoverageSchema
        })
      })
      .refine(
        ({ listing, worktrees }) =>
          listing.totalCount === worktrees.length &&
          listing.enumerated === worktrees.length &&
          !listing.coverage.overflow &&
          listing.coverage.unknown.length === 0
      ),
    fenced: (snapshot) => decideHostWorktreeCatalogRecord(snapshot, withoutAgentState)
  }
})

export const nativeHostWorktreeCatalogQuery = defineHostQuery<
  typeof NO_HOST_LIST_INPUT,
  WorktreeCatalogSnapshot
>({
  ...hostedHostWorktreeCatalogQuery,
  abortable: undefined,
  canAutomaticallyRefetch: undefined,
  retry: undefined,
  structuralSharing: undefined,
  refetchOnWindowFocus: true,
  signal: {
    events: ['worktreesChanged', 'reposChanged', 'worktreeRowsChanged'],
    floorMs: HOST_LIST_POLL_MS
  },
  fetch: (client, _target, _input, previous) => readWorktreeCatalogSnapshot(client, previous),
  persist: {
    version: 1,
    dataSchema: z.object({ snapshotId: z.null(), worktrees: z.array(storedWorktreeRow) }),
    strip: (data) => ({ snapshotId: null, worktrees: data.worktrees.map(withoutAgentState) })
  }
})

export const hostWorktreeCatalogQuery =
  Platform.OS === 'web' ? hostedHostWorktreeCatalogQuery : nativeHostWorktreeCatalogQuery

// Native Home's per-desktop counts (home-host-worktree-fetch.ts); keyed here so the page never loads Home's module.
export const HOME_WORKTREE_COUNTS_FAMILY = 'worktree.homeCounts'
export const homeWorktreeCountsKey = (hostId: string) =>
  hostQueryKey(hostId, HOME_WORKTREE_COUNTS_FAMILY, HOST_LIST_TARGET, NO_HOST_LIST_INPUT)

export const hostWorktreeCatalogKey = (hostId: string) =>
  hostQueryKey(hostId, hostWorktreeCatalogQuery.family, HOST_LIST_TARGET, NO_HOST_LIST_INPUT)

/** The host's catalog as this JS world last read it, or null; a copy, since screens may sort it in place. */
export function cachedHostWorktrees(
  queryClient: QueryClient,
  hostId: string | undefined
): Worktree[] | null {
  if (!hostId) {
    return null
  }
  const cached =
    queryClient.getQueryData<WorktreeCatalogSnapshot>(hostWorktreeCatalogKey(hostId)) ??
    // Native Home's last read, for the wide layout's host list beside it; shown only, never a delta base.
    queryClient.getQueryData<{ catalog?: WorktreeCatalogSnapshot }>(homeWorktreeCountsKey(hostId))
      ?.catalog
  const rows = catalogDisplayRows(cached)
  return rows ? [...rows] : null
}
