import { useCallback } from 'react'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useAllWorktrees } from '@/store/slices/worktrees/listing/use-worktree-catalog'
import { useRepoMap } from '@/store/repos/use-repository-catalog'
import {
  useWorktreeGitStatusObservation,
  SLOW_GIT_POLL_BACKOFF
} from './use-worktree-git-status-observation'
import { useStaleConflictOperationPolling } from './stale-conflict-operation-poll'
import { useSessionDirtyWorktreesGitStatus } from './use-session-dirty-worktrees-git-status'
import { appStoreActions } from '@/store/actions'
export function useGitStatusPolling(options: { enabled?: boolean } = {}): void {
  useWorktreeGitStatusObservation(null, options)
  const enabled = options.enabled ?? true
  const activeWorktreeId = useAppStoreKey('activeWorktreeId')
  const allWorktrees = useAllWorktrees()
  const repoMap = useRepoMap()
  const conflictOperationByWorktree = useAppStoreKey('gitConflictOperationByWorktree')
  const setConflictOperation = appStoreActions.setConflictOperation
  const sshConnectionStates = useAppStoreKey('sshConnectionStates')
  const isConnectionReady = useCallback(
    (id: string | null | undefined) => !id || sshConnectionStates.get(id)?.status === 'connected',
    [sshConnectionStates]
  )
  useStaleConflictOperationPolling({
    enabled,
    activeWorktreeId,
    allWorktrees,
    repoMap,
    conflictOperationByWorktree,
    setConflictOperation,
    isConnectionReady,
    slowTaskBackoff: SLOW_GIT_POLL_BACKOFF
  })
  useSessionDirtyWorktreesGitStatus(enabled)
}

/** Headless host so the polling chunk loads only once the workspace session is ready. */
export function GitStatusPolling(): null {
  useGitStatusPolling()
  return null
}
