import { useMemo } from 'react'
import { useAppStore } from '@/store'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import type { GitStatusEntry } from '../../../../../../shared/git/status/git-status-types'
import type { Worktree } from '../../../../../../shared/worktree/types'
import type { WorktreeDeleteState } from '../../../../store/slices/worktrees/teardown/worktree-delete-state-types'
import {
  getDeleteWorktreeChangeCheckStates,
  getDeleteWorktreeDirtyChangeCounts,
  getDeleteWorktreeDirtyChangePreviews
} from './delete-worktree-dirty-change-counts'

const EMPTY_GIT_STATUS_BY_WORKTREE: Record<string, GitStatusEntry[]> = {}
const EMPTY_GIT_STATUS_READ_ERROR_BY_WORKTREE: Record<string, string | undefined> = {}

export function useDeleteWorktreeDirtyChanges({
  deleteTargets,
  gitStatusByWorktreeIdentity,
  deleteStateByWorktreeId,
  repoMap
}: {
  deleteTargets: readonly Worktree[]
  gitStatusByWorktreeIdentity: ReadonlyMap<string, readonly GitStatusEntry[] | null>
  deleteStateByWorktreeId: Record<string, WorktreeDeleteState | undefined>
  repoMap: ReadonlyMap<string, Repo>
}) {
  const hasTargets = deleteTargets.length > 0
  // Avoid subscribing to fleet-wide git status maps when no delete dialog is open.
  const gitStatusByWorktree = useAppStore((s) =>
    hasTargets ? s.gitStatusByWorktree : EMPTY_GIT_STATUS_BY_WORKTREE
  )
  const gitStatusReadErrorByWorktree = useAppStore((s) =>
    hasTargets ? s.gitStatusReadErrorByWorktree : EMPTY_GIT_STATUS_READ_ERROR_BY_WORKTREE
  )
  return useMemo(() => {
    const statusInput = {
      deleteTargets,
      gitStatusByWorktree,
      gitStatusReadErrorByWorktree,
      gitStatusByWorktreeIdentity,
      repoMap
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
    gitStatusByWorktreeIdentity,
    gitStatusReadErrorByWorktree,
    repoMap
  ])
}
