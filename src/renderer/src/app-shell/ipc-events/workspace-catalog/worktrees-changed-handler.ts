import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import { hostWorktreeTarget } from '#shared/worktree/host-qualified-identity'
import type { WorktreeSortOrderUpdate } from '#shared/worktree/metadata/sort-order-update'
import { buildRuntimeClientEventEnvironmentKey } from '@/app-shell/ipc-events/runtime-events/runtime-environment-subscription-selection'
import {
  captureWorkspaceSelection,
  isWorkspaceSelected,
  restoreWorkspaceSelection
} from '@/lib/workspace/ownership/active-workspace-host'
import { useAppStore } from '@/store/index'
import { transitionLaunchDrafts } from '@/store/native-chat/drafts/native-chat-launch-draft-transition'
import { hasHostRowsForSortOrders } from '@/store/slices/worktrees/listing/worktree-sort-order-patch'
import { isRemoteWorktreeLineageFresh } from '@/store/slices/worktrees/metadata/worktree-lineage-readiness'
import type { AppState } from '@/store/types'
import {
  selectDetectedWorktreesByRepo,
  selectWorktreesByRepo
} from '@/store/workspaces/catalog/workspace-record-fields'
import type {
  WorktreeChangeOwner,
  WorktreeChangeRefreshHandler,
  WorktreeRename
} from './worktree-change-refresh-queue'
import type { WorktreeSortOrderPublicationBatch } from './worktree-sort-order-publication-batch'

const WORKTREE_RENAME_PURGE_GRACE_MS = 20_000

const recentlyRenamedWorktreeIdExpiry = new Map<string, number>()

// Why the subscription key: it changes on reconnect, re-pair and event-stream replay invalidation.
export function runtimeSortOrderFence(environmentId: string): string {
  return buildRuntimeClientEventEnvironmentKey([environmentId])
}

/** Applies one repo's change event: patch published orders, or reread the repo and drop what is gone. */
export function createWorktreesChangedHandler(
  sortOrderBatch: WorktreeSortOrderPublicationBatch,
  isRuntimeEnvironmentActive: () => boolean
): WorktreeChangeRefreshHandler {
  return async (repoId, renamed, options) => {
    const published = usablePublishedOrders(repoId, renamed, options)
    if (published && (await applyPublishedSortOrders(sortOrderBatch, repoId, published))) {
      return
    }
    const localRefreshStartedWithRuntime =
      options?.forceLocalOwner === true && isRuntimeEnvironmentActive()
    // Rekey maps before the deletion diff so renames retain state.
    const renamedSelection = renamed ? migrateRenamedWorktree(repoId, renamed, options) : null
    // Diff around refetch to purge externally deleted worktree state and prevent zombie PTY entries.
    const state = useAppStore.getState()
    const before =
      getAuthoritativeDetectedWorktreeIds(state, repoId) ??
      getVisibleWorktreeIdsForRepo(state, repoId)
    await refetchRepoWorktrees(repoId, renamed, options)
    // Why only if unchanged: a workspace or twin copy picked during the refresh is the user's.
    if (renamedSelection && isWorkspaceSelected(useAppStore.getState(), renamedSelection)) {
      // ID changes unmount active panes; reactivate so tab reconciliation restores them immediately.
      restoreWorkspaceSelection(useAppStore.getState(), renamedSelection)
    }
    const now = Date.now()
    // Prune rename grace before the early return so local events cannot leak entries indefinitely.
    pruneExpiredRenames(now)
    // Forced-local scans cannot prove runtime absence; fetch still purges local host rows, while space entries await local-only rescan.
    if (
      options?.forceLocalOwner &&
      (localRefreshStartedWithRuntime || isRuntimeEnvironmentActive())
    ) {
      return
    }
    purgeDeletedWorktrees(repoId, before, options, now)
  }
}

function getAuthoritativeDetectedWorktreeIds(state: AppState, repoId: string): Set<string> | null {
  const detected = selectDetectedWorktreesByRepo(state)[repoId]
  return detected?.authoritative === true
    ? new Set([
        ...detected.worktrees.map((worktree) => worktree.id),
        ...(detected.keptWorktreeIds ?? [])
      ])
    : null
}

function getVisibleWorktreeIdsForRepo(state: AppState, repoId: string): Set<string> {
  return new Set((selectWorktreesByRepo(state)[repoId] ?? []).map((worktree) => worktree.id))
}

type PublishedSortOrders = {
  environmentId: string
  executionHostId: ExecutionHostId
  sortOrders: WorktreeSortOrderUpdate[]
  sortOrderFence: string
}

/** The orders a paired host published for rows this window already has, or null when it must reread them. */
function usablePublishedOrders(
  repoId: string,
  renamed: WorktreeRename | undefined,
  options: WorktreeChangeOwner | undefined
): PublishedSortOrders | null {
  if (options?.sortOrderOnly !== true || renamed || options.forceLocalOwner) {
    return null
  }
  const { executionHostId, sortOrders, sortOrderFence } = options
  const owner = parseExecutionHostId(executionHostId)
  if (
    !executionHostId ||
    !sortOrders ||
    owner?.kind !== 'runtime' ||
    sortOrderFence !== runtimeSortOrderFence(owner.environmentId) ||
    !hasHostRowsForSortOrders(useAppStore.getState(), repoId, executionHostId, sortOrders)
  ) {
    return null
  }
  return { environmentId: owner.environmentId, executionHostId, sortOrders, sortOrderFence }
}

/** False when the values went stale before they were applied, so the caller must reread the repo. */
async function applyPublishedSortOrders(
  sortOrderBatch: WorktreeSortOrderPublicationBatch,
  repoId: string,
  { environmentId, executionHostId, sortOrders, sortOrderFence }: PublishedSortOrders
): Promise<boolean> {
  // Why: the host published the saved values, so refetching the repo would only re-download them (#27268).
  const submittedListing = selectWorktreesByRepo(useAppStore.getState())[repoId]
  // Awaiting keeps this repo's later events (renames, structural refreshes) behind the patch.
  const outcome = await sortOrderBatch.submit({
    repoId,
    hostId: executionHostId,
    sortOrders,
    isCurrent: () =>
      sortOrderFence === runtimeSortOrderFence(environmentId) &&
      selectWorktreesByRepo(useAppStore.getState())[repoId] === submittedListing &&
      hasHostRowsForSortOrders(useAppStore.getState(), repoId, executionHostId, sortOrders)
  })
  if (outcome === 'refetch') {
    return false
  }
  // Keep the existing retry for a host whose lineage snapshot is not fresh.
  if (outcome === 'applied' && !isRemoteWorktreeLineageFresh(useAppStore.getState, environmentId)) {
    await useAppStore.getState().fetchWorktreeLineage({ executionHostId })
  }
  return true
}

/** Moves state to the renamed id. Returns the selection to restore if the old id was the active workspace. */
function migrateRenamedWorktree(
  repoId: string,
  { oldWorktreeId, newWorktreeId }: WorktreeRename,
  options: WorktreeChangeOwner | undefined
): ReturnType<typeof captureWorkspaceSelection> | null {
  const state = useAppStore.getState()
  const selection = captureWorkspaceSelection(state)
  const owners = new Set(
    state.repos
      .filter(
        (repo) =>
          repo.id === repoId &&
          (!options?.forceLocalOwner || !getRepoExecutionHostId(repo).startsWith('runtime:'))
      )
      .map(getRepoExecutionHostId)
  )
  const owner = options?.executionHostId ?? (owners.size === 1 ? [...owners][0] : undefined)
  if (owner) {
    transitionLaunchDrafts((source) =>
      source.executionHostId === owner && source.workspaceId === oldWorktreeId
        ? { executionHostId: owner, workspaceId: newWorktreeId }
        : undefined
    )
  }
  // Shield both ids from the deletion diff across the rename's event burst — the worktree list lags the on-disk move.
  const expiry = Date.now() + WORKTREE_RENAME_PURGE_GRACE_MS
  recentlyRenamedWorktreeIdExpiry.set(oldWorktreeId, expiry)
  recentlyRenamedWorktreeIdExpiry.set(newWorktreeId, expiry)
  const hosts = new Set(
    state.repos.filter((repo) => repo.id === repoId).map(getRepoExecutionHostId)
  )
  useAppStore
    .getState()
    .migrateWorktreeIdentity(oldWorktreeId, newWorktreeId, hosts.size > 1 ? owner : undefined)
  return selection.worktreeId === oldWorktreeId ? { ...selection, worktreeId: newWorktreeId } : null
}

async function refetchRepoWorktrees(
  repoId: string,
  renamed: WorktreeRename | undefined,
  options: WorktreeChangeOwner | undefined
): Promise<void> {
  const executionHostId = options?.executionHostId
  await useAppStore
    .getState()
    .fetchWorktrees(
      repoId,
      options?.forceLocalOwner
        ? { forceLocalOwner: true, forceFresh: true }
        : executionHostId
          ? { executionHostId, suppressRemoteLineageRefresh: true, forceFresh: true }
          : { forceFresh: true }
    )
  const owner = parseExecutionHostId(executionHostId)
  const lineageStaysFresh =
    options?.sortOrderOnly === true &&
    owner?.kind === 'runtime' &&
    !renamed &&
    !options.forceLocalOwner &&
    isRemoteWorktreeLineageFresh(useAppStore.getState, owner.environmentId)
  if (!lineageStaysFresh) {
    await useAppStore
      .getState()
      .fetchWorktreeLineage(
        options?.forceLocalOwner
          ? { forceLocalOwner: true }
          : executionHostId
            ? { executionHostId }
            : undefined
      )
  }
}

function pruneExpiredRenames(now: number): void {
  for (const [id, expiry] of recentlyRenamedWorktreeIdExpiry) {
    if (expiry <= now) {
      recentlyRenamedWorktreeIdExpiry.delete(id)
    }
  }
}

/** Drops state for worktrees an authoritative listing no longer has. */
function purgeDeletedWorktrees(
  repoId: string,
  before: ReadonlySet<string>,
  options: WorktreeChangeOwner | undefined,
  now: number
): void {
  const state = useAppStore.getState()
  const after = getAuthoritativeDetectedWorktreeIds(state, repoId)
  if (!after) {
    return
  }
  // A recently renamed worktree's old/new id isn't a deletion — its state moved to the new id; the list just lags.
  const removed = [...before].filter(
    (id) => !after.has(id) && (recentlyRenamedWorktreeIdExpiry.get(id) ?? 0) <= now
  )
  if (removed.length === 0) {
    return
  }
  console.warn(
    `[worktree-purge] diff-based purge removing state for ${removed.length} worktree(s):`,
    removed
  )
  const purgeHostId =
    options?.executionHostId ??
    // A forced-local refresh owns only the local host's panes.
    (options?.forceLocalOwner ? LOCAL_EXECUTION_HOST_ID : undefined)
  state.purgeWorktreeTerminalState(
    purgeHostId ? removed.map((id) => hostWorktreeTarget({ id, hostId: purgeHostId })) : removed
  )
  state.removeWorkspaceSpaceWorktrees(removed)
}
