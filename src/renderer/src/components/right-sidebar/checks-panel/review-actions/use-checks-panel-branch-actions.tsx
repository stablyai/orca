import { useCallback, useRef } from 'react'

import { appStoreActions } from '@/store/actions'
import { translate } from '@/i18n/i18n'
import { runWithFinally } from '@/lib/run-with-finally'
import { resolveRemoteOperationErrorMessage } from '@/lib/source-control/remote/source-control-remote-error'
import { useStateByKey } from '@/hooks/use-state-by-key'
import type { ChecksPanelGroups } from '../panel/panel-groups'

export function useChecksPanelBranchActions({
  workspace,
  gitStatus,
  review
}: Pick<ChecksPanelGroups, 'workspace' | 'gitStatus' | 'review'>) {
  const { activeConnectionId, activeWorktree, activeWorktreeId, ownerTarget } = workspace
  const {
    isPublishingBranch,
    isRemoteOperationActive,
    setGitStatusRefreshNonce,
    setIsPublishingBranch
  } = gitStatus
  const { fetchUpstreamStatus, pullBranch, pushBranch, syncBranch } = appStoreActions
  const { worktreeActionKey } = review
  const [isSyncingBranch, setIsSyncingBranch] = useStateByKey<boolean>(worktreeActionKey, false)
  const [isForcePushingBranch, setIsForcePushingBranch] = useStateByKey<boolean>(
    worktreeActionKey,
    false
  )
  const [isPullingBranch, setIsPullingBranch] = useStateByKey<boolean>(worktreeActionKey, false)
  // Claimed synchronously so Pull and Force Push cannot overlap before busy state renders.
  const pullOrForcePushInFlightRef = useRef(new Set<string>())
  /** Returns the push error to show, or null once the branch is pushed. */
  const pushBeforeCreatePullRequest = useCallback(
    async (publish: boolean): Promise<string | null> => {
      if (!activeWorktreeId || !activeWorktree?.path) {
        return translate(
          'sourceControl.createReviewFailure.pushFailed',
          'Push failed. Resolve the push error, then try again.'
        )
      }
      const connectionId = activeConnectionId ?? undefined
      const { path, pushTarget } = activeWorktree
      const options = { runtimeTarget: ownerTarget }
      try {
        await pushBranch(activeWorktreeId, path, publish, connectionId, pushTarget, options)
      } catch (error) {
        return resolveRemoteOperationErrorMessage(error, { isPush: true })
      }
      // The push landed; a failed status read must not make Create push again.
      const target = publish ? pushTarget : undefined
      const status = fetchUpstreamStatus(activeWorktreeId, path, connectionId, target, options)
      await status.catch(() => undefined)
      return null
    },
    [
      activeConnectionId,
      activeWorktree,
      activeWorktreeId,
      fetchUpstreamStatus,
      ownerTarget,
      pushBranch
    ]
  )

  const handlePublishBranch = useCallback(async (): Promise<void> => {
    if (
      !activeWorktreeId ||
      !activeWorktree?.path ||
      isPublishingBranch ||
      isRemoteOperationActive
    ) {
      return
    }
    const connectionId = activeConnectionId ?? undefined
    setIsPublishingBranch(true)
    await runWithFinally(
      async () => {
        try {
          await pushBranch(
            activeWorktreeId,
            activeWorktree.path,
            true,
            connectionId,
            activeWorktree.pushTarget,
            { runtimeTarget: ownerTarget }
          )
          await fetchUpstreamStatus(
            activeWorktreeId,
            activeWorktree.path,
            connectionId,
            activeWorktree.pushTarget,
            { runtimeTarget: ownerTarget }
          )
        } catch {
          // Store remote actions already surface the publish failure toast.
        }
      },
      () => {
        // Publishing changes the upstream boundary used to choose Publish/Create/Push & Create.
        setGitStatusRefreshNonce((value) => value + 1)
        setIsPublishingBranch(false)
      }
    )
  }, [
    activeWorktree,
    activeWorktreeId,
    activeConnectionId,
    fetchUpstreamStatus,
    isPublishingBranch,
    isRemoteOperationActive,
    ownerTarget,
    pushBranch,
    setIsPublishingBranch,
    setGitStatusRefreshNonce
  ])

  // Reuse Source Control's runtime-scoped sync and push target to satisfy needs_sync blockers.
  const handleSyncBranch = useCallback(async (): Promise<void> => {
    if (!activeWorktreeId || !activeWorktree?.path || isSyncingBranch || isRemoteOperationActive) {
      return
    }
    const connectionId = activeConnectionId ?? undefined
    setIsSyncingBranch(true)
    await runWithFinally(
      async () => {
        try {
          await syncBranch(
            activeWorktreeId,
            activeWorktree.path,
            connectionId,
            activeWorktree.pushTarget,
            { runtimeTarget: ownerTarget }
          )
          await fetchUpstreamStatus(
            activeWorktreeId,
            activeWorktree.path,
            connectionId,
            activeWorktree.pushTarget,
            { runtimeTarget: ownerTarget }
          )
        } catch {
          // Store remote actions already surface the sync failure toast.
        }
      },
      () => {
        // Sync changes ahead/behind and therefore the available review-creation action.
        setGitStatusRefreshNonce((value) => value + 1)
        setIsSyncingBranch(false)
      }
    )
  }, [
    activeWorktree,
    activeWorktreeId,
    activeConnectionId,
    fetchUpstreamStatus,
    isSyncingBranch,
    isRemoteOperationActive,
    ownerTarget,
    syncBranch,
    setIsSyncingBranch,
    setGitStatusRefreshNonce
  ])
  // Diverged twins: Pull merges both versions; a conflict surfaces through the git status refresh.
  const handlePullBranch = useCallback(async (): Promise<void> => {
    if (
      !activeWorktreeId ||
      !activeWorktree?.path ||
      isPullingBranch ||
      isForcePushingBranch ||
      isRemoteOperationActive ||
      pullOrForcePushInFlightRef.current.has(worktreeActionKey)
    ) {
      return
    }
    const connectionId = activeConnectionId ?? undefined
    pullOrForcePushInFlightRef.current.add(worktreeActionKey)
    setIsPullingBranch(true)
    await runWithFinally(
      async () => {
        try {
          await pullBranch(
            activeWorktreeId,
            activeWorktree.path,
            connectionId,
            activeWorktree.pushTarget,
            { runtimeTarget: ownerTarget }
          )
        } catch {
          // Store remote actions already surface the pull failure toast.
        }
      },
      () => {
        pullOrForcePushInFlightRef.current.delete(worktreeActionKey)
        setGitStatusRefreshNonce((value) => value + 1)
        setIsPullingBranch(false)
      }
    )
  }, [
    activeWorktree,
    activeWorktreeId,
    activeConnectionId,
    isForcePushingBranch,
    isPullingBranch,
    isRemoteOperationActive,
    ownerTarget,
    pullBranch,
    setGitStatusRefreshNonce,
    setIsPullingBranch,
    worktreeActionKey
  ])
  const handleForcePushBranch = useCallback(async (): Promise<void> => {
    if (
      !activeWorktreeId ||
      !activeWorktree?.path ||
      isForcePushingBranch ||
      isPullingBranch ||
      isRemoteOperationActive ||
      pullOrForcePushInFlightRef.current.has(worktreeActionKey)
    ) {
      return
    }
    const connectionId = activeConnectionId ?? undefined
    pullOrForcePushInFlightRef.current.add(worktreeActionKey)
    setIsForcePushingBranch(true)
    await runWithFinally(
      async () => {
        try {
          await pushBranch(
            activeWorktreeId,
            activeWorktree.path,
            false,
            connectionId,
            activeWorktree.pushTarget,
            { forceWithLease: true, runtimeTarget: ownerTarget }
          )
          await fetchUpstreamStatus(
            activeWorktreeId,
            activeWorktree.path,
            connectionId,
            activeWorktree.pushTarget,
            { runtimeTarget: ownerTarget }
          )
        } catch {
          // Store remote actions already surface the force push failure toast.
        }
      },
      () => {
        pullOrForcePushInFlightRef.current.delete(worktreeActionKey)
        setGitStatusRefreshNonce((value) => value + 1)
        setIsForcePushingBranch(false)
      }
    )
  }, [
    activeWorktree,
    activeWorktreeId,
    activeConnectionId,
    fetchUpstreamStatus,
    isForcePushingBranch,
    isPullingBranch,
    isRemoteOperationActive,
    ownerTarget,
    pushBranch,
    setGitStatusRefreshNonce,
    setIsForcePushingBranch,
    worktreeActionKey
  ])

  return {
    pushBeforeCreatePullRequest,
    handlePublishBranch,
    handleSyncBranch,
    handlePullBranch,
    handleForcePushBranch,
    isSyncingBranch,
    isPullingBranch,
    isForcePushingBranch
  }
}

export type ChecksPanelBranchActionsState = ReturnType<typeof useChecksPanelBranchActions>
