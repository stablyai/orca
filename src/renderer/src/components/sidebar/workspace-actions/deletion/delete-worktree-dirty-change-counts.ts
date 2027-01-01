import { catalogRemovalHostId } from '@/lib/workspace/ownership/worktree-operation-route'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import type { Repo } from '#shared/repository/repo-types'
import type { GitFileStatus, GitStatusEntry } from '#shared/git/status/git-status-types'
import type { Worktree } from '#shared/worktree/types'
import { getWorktreeHostIdentity } from '#shared/worktree/host-qualified-identity'
import type { WorktreeDeleteState } from '../../../../store/slices/worktrees/teardown/worktree-delete-state-types'
import { buildStatusMap } from '#shared/git/status/git-path-decoration'
import { isFolderWorkspaceDelete } from './delete-worktree-dialog-copy'
import { getDeleteStateForWorktreeHost } from '@/store/slices/worktrees/teardown/worktree-delete-state-host-match'

export type DeleteWorktreeChangeCheckState = 'checking' | 'complete' | 'unavailable'

type DeleteWorktreeStatusInput<Entry> = {
  deleteTargets: readonly Worktree[]
  gitStatusByWorktree: Record<string, readonly Entry[] | undefined>
  gitStatusHostByWorktree: Record<string, ExecutionHostId | null | undefined>
  gitStatusReadErrorByWorktree: Record<string, string | undefined>
  gitStatusByWorktreeIdentity?: ReadonlyMap<string, readonly Entry[] | null>
  repos: readonly Repo[]
}

export function getTrustedStoreGitStatus<Entries>(
  item: Worktree,
  store: {
    repos: readonly Repo[]
    gitStatusByWorktree: Record<string, Entries | undefined>
    gitStatusHostByWorktree: Record<string, ExecutionHostId | null | undefined>
    gitStatusReadErrorByWorktree: Record<string, string | undefined>
  }
): Entries | undefined {
  // A bare-id cache may belong to the other host or predate a failed refresh.
  const entries = store.gitStatusByWorktree[item.id]
  if (
    entries === undefined ||
    item.taskFolderRoot ||
    store.gitStatusReadErrorByWorktree[item.id] !== undefined ||
    item.hostId ||
    store.gitStatusHostByWorktree[item.id] !== 'local' ||
    catalogRemovalHostId(store, item) !== 'local'
  ) {
    return undefined
  }
  return entries
}

function getStatusEntries<Entry>(
  item: Worktree,
  input: DeleteWorktreeStatusInput<Entry>
): readonly Entry[] | null | undefined {
  return (
    getTrustedStoreGitStatus(item, input) ??
    input.gitStatusByWorktreeIdentity?.get(getWorktreeHostIdentity(item))
  )
}

export function getDeleteWorktreeChangeCheckStates(
  input: DeleteWorktreeStatusInput<unknown>
): Map<string, DeleteWorktreeChangeCheckState> {
  const result = new Map<string, DeleteWorktreeChangeCheckState>()
  for (const item of input.deleteTargets) {
    if (item.isMainWorktree || isFolderWorkspaceDelete(input.repos, item)) {
      continue
    }
    const entries = getStatusEntries(item, input)
    result.set(
      item.hostId ? getWorktreeHostIdentity(item) : item.id,
      entries === null ? 'unavailable' : entries === undefined ? 'checking' : 'complete'
    )
  }
  return result
}

export function orderDeleteWorktreeStatusHydrationTargets({
  targets,
  visibleTargets,
  activeWorktreeId,
  activeExecutionHostId
}: {
  targets: readonly Worktree[]
  visibleTargets: readonly Worktree[]
  activeWorktreeId: string | null
  activeExecutionHostId: string | null
}): Worktree[] {
  const visibleIdentities = new Set(visibleTargets.map(getWorktreeHostIdentity))
  return targets
    .map((target, index) => {
      const isActive =
        target.id === activeWorktreeId &&
        (!activeExecutionHostId || (target.hostId ?? 'local') === activeExecutionHostId)
      const rank = isActive ? 0 : visibleIdentities.has(getWorktreeHostIdentity(target)) ? 1 : 2
      return { target, index, rank }
    })
    .sort((left, right) => left.rank - right.rank || left.index - right.index)
    .map(({ target }) => target)
}

export function getDeleteWorktreeDirtyChangeCounts(
  input: DeleteWorktreeStatusInput<unknown> & {
    deleteStateByWorktreeId: Record<string, WorktreeDeleteState | undefined>
  }
): Map<string, number> {
  const result = new Map<string, number>()
  for (const item of input.deleteTargets) {
    if (item.isMainWorktree || isFolderWorkspaceDelete(input.repos, item)) {
      continue
    }
    const resultKey = item.hostId ? getWorktreeHostIdentity(item) : item.id
    const forceDeleteReason = getDeleteStateForWorktreeHost(
      item,
      input.deleteStateByWorktreeId
    )?.forceDeleteReason
    const changeCount = getStatusEntries(item, input)?.length
    if ((changeCount ?? 0) > 0) {
      result.set(resultKey, changeCount ?? 0)
    } else if (forceDeleteReason === 'dirty') {
      // Git proved dirty state before renderer status loaded; warn without inventing a file count.
      result.set(resultKey, 0)
    }
  }
  return result
}

/** Force waives what the dialog showed: listed changes, or that they could not be checked. */
export function confirmsForcedDelete(
  repos: readonly Repo[],
  item: Pick<Worktree, 'id' | 'hostId' | 'repoId' | 'runtimeOwnerEnvironmentId'>,
  dirtyChanges: {
    checkStates: ReadonlyMap<string, DeleteWorktreeChangeCheckState>
    counts: ReadonlyMap<string, number>
  }
): boolean {
  const key = item.hostId ? getWorktreeHostIdentity(item) : item.id
  if (dirtyChanges.counts.has(key)) {
    return true
  }
  const checkState = dirtyChanges.checkStates.get(key)
  // A folder has no change check; a Git row without one, such as one restamped while open, was never shown.
  return checkState ? checkState === 'unavailable' : isFolderWorkspaceDelete(repos, item)
}

export type DeleteWorktreeDirtyFile = {
  path: string
  status: GitFileStatus
  hasUnresolvedConflict: boolean
}

export type DeleteWorktreeDirtyChangePreview = {
  files: readonly DeleteWorktreeDirtyFile[]
  remainingPathCount: number
}

export function getDeleteWorktreeDirtyChangePreview(
  entries: readonly GitStatusEntry[]
): DeleteWorktreeDirtyChangePreview {
  const statusByPath = buildStatusMap(entries)
  const conflictPaths = new Set(
    entries.filter((entry) => entry.conflictStatus === 'unresolved').map((entry) => entry.path)
  )
  const files: DeleteWorktreeDirtyFile[] = []
  for (const [path, status] of statusByPath) {
    if (files.length === 10) {
      break
    }
    files.push({ path, status, hasUnresolvedConflict: conflictPaths.has(path) })
  }
  return { files, remainingPathCount: statusByPath.size - files.length }
}

export function getDeleteWorktreeDirtyChangePreviews(
  input: DeleteWorktreeStatusInput<GitStatusEntry>
): Map<string, DeleteWorktreeDirtyChangePreview> {
  const result = new Map<string, DeleteWorktreeDirtyChangePreview>()
  for (const item of input.deleteTargets) {
    if (item.isMainWorktree || isFolderWorkspaceDelete(input.repos, item)) {
      continue
    }
    const resultKey = item.hostId ? getWorktreeHostIdentity(item) : item.id
    const entries = getStatusEntries(item, input)
    if (entries?.length) {
      result.set(resultKey, getDeleteWorktreeDirtyChangePreview(entries))
    }
  }
  return result
}
