import { useMemo } from 'react'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import type { AppState } from '@/store/types'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import type { GitStatusEntry } from '../../../../../../shared/git/status/git-status-types'
import type { Worktree } from '../../../../../../shared/worktree/types'
import type { WorktreeDeleteState } from '../../../../store/slices/worktrees/teardown/worktree-delete-state-types'
import {
  getDeleteWorktreeChangeCheckStates,
  getDeleteWorktreeDirtyChangeCounts,
  getDeleteWorktreeDirtyChangePreviews
} from './delete-worktree-dirty-change-counts'

const EMPTY_GIT_STATUS: AppState['gitStatusByWorktree'] = {}
const EMPTY_GIT_STATUS_HOSTS: AppState['gitStatusHostByWorktree'] = {}
const EMPTY_GIT_STATUS_ERRORS: AppState['gitStatusReadErrorByWorktree'] = {}

function createScopedWorktreeRecordSelector<V>(empty: Record<string, V>) {
  let prevSource: Record<string, V> | undefined
  let prevTargets: readonly Worktree[] | undefined
  let scoped: Record<string, V> = empty
  let scopedCount = 0

  return (targets: readonly Worktree[], source: Record<string, V>): Record<string, V> => {
    if (targets.length === 0) {
      prevSource = undefined
      prevTargets = targets
      scoped = empty
      scopedCount = 0
      return empty
    }
    if (prevSource === source && prevTargets === targets) {
      return scoped
    }
    prevSource = source
    prevTargets = targets
    let changed = false
    let nextCount = 0
    for (let i = 0; i < targets.length; i += 1) {
      const id = targets[i].id
      const val = source[id]
      if (val !== undefined) {
        nextCount += 1
        if (scoped[id] !== val) {
          changed = true
        }
      } else if (scoped[id] !== undefined) {
        changed = true
      }
    }
    if (!changed && nextCount === scopedCount) {
      return scoped
    }
    if (nextCount === 0) {
      scoped = empty
      scopedCount = 0
      return empty
    }
    const next: Record<string, V> = {}
    for (let i = 0; i < targets.length; i += 1) {
      const id = targets[i].id
      const val = source[id]
      if (val !== undefined) {
        next[id] = val
      }
    }
    scoped = next
    scopedCount = nextCount
    return scoped
  }
}

export function useDeleteWorktreeDirtyChanges({
  deleteTargets,
  gitStatusByWorktreeIdentity,
  deleteStateByWorktreeId,
  repos
}: {
  deleteTargets: readonly Worktree[]
  gitStatusByWorktreeIdentity: ReadonlyMap<string, readonly GitStatusEntry[] | null>
  deleteStateByWorktreeId: Record<string, WorktreeDeleteState | undefined>
  repos: readonly Repo[]
}) {
  const selectStatus = useMemo(() => createScopedWorktreeRecordSelector(EMPTY_GIT_STATUS), [])
  const selectHosts = useMemo(() => createScopedWorktreeRecordSelector(EMPTY_GIT_STATUS_HOSTS), [])
  const selectErrors = useMemo(
    () => createScopedWorktreeRecordSelector(EMPTY_GIT_STATUS_ERRORS),
    []
  )
  const gitStatusByWorktree = useAppStoreKey('gitStatusByWorktree', (gitStatusByWorktree) =>
    selectStatus(deleteTargets, gitStatusByWorktree)
  )
  const gitStatusHostByWorktree = useAppStoreKey('gitStatusHostByWorktree', (source) =>
    selectHosts(deleteTargets, source)
  )
  const gitStatusReadErrorByWorktree = useAppStoreKey(
    'gitStatusReadErrorByWorktree',
    (gitStatusReadErrorByWorktree) => selectErrors(deleteTargets, gitStatusReadErrorByWorktree)
  )
  return useMemo(() => {
    const statusInput = {
      deleteTargets,
      gitStatusByWorktree,
      gitStatusHostByWorktree,
      gitStatusReadErrorByWorktree,
      gitStatusByWorktreeIdentity,
      repos
    }
    return {
      checkStates: getDeleteWorktreeChangeCheckStates(statusInput),
      counts: getDeleteWorktreeDirtyChangeCounts({ ...statusInput, deleteStateByWorktreeId }),
      previews: getDeleteWorktreeDirtyChangePreviews(statusInput)
    }
  }, [
    deleteStateByWorktreeId,
    deleteTargets,
    gitStatusByWorktree,
    gitStatusHostByWorktree,
    gitStatusByWorktreeIdentity,
    gitStatusReadErrorByWorktree,
    repos
  ])
}
