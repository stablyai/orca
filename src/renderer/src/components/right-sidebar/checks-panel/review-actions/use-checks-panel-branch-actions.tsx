import { isBackendOutcomeUnknown } from '#shared/backend/backend-document-ipc'
import { useCallback } from 'react'

import { appStoreActions } from '@/store/actions'
import { displayedPushLease } from '#shared/git/remotes/git-upstream-status'
import { runWithFinally } from '@/lib/run-with-finally'
import { useStateByKey } from '@/hooks/use-state-by-key'
import type { ChecksPanelGroups } from '../panel/panel-groups'

export function useChecksPanelBranchActions({
  workspace,
  gitStatus,
  review,
  eligibility
}: Pick<ChecksPanelGroups, 'workspace' | 'gitStatus' | 'review' | 'eligibility'>) {
  const { activeConnectionId, activeWorktree, activeWorktreeId, ownerTarget } = workspace
  const {
    isPublishingBranch,
    isRemoteOperationActive,
    setGitStatusRefreshNonce,
    setIsPublishingBranch
  } = gitStatus
  const { fetchUpstreamStatus, pushBranch, syncBranch } = appStoreActions
  const { publishActionRemoteStatus } = eligibility
  const { worktreeActionKey } = review
  const [isSyncingBranch, setIsSyncingBranch] = useStateByKey<boolean>(worktreeActionKey, false)
  const [isForcePushingBranch, setIsForcePushingBranch] = useStateByKey<boolean>(
    worktreeActionKey,
    false
  )
  const pushBeforeCreatePullRequest = useCallback(async (): Promise<boolean | 'may-be-done'> => {
    if (!activeWorktreeId || !activeWorktree?.path) {
      return false
    }
    const connectionId = activeConnectionId ?? undefined
    try {
      await pushBranch(
        activeWorktreeId,
        activeWorktree.path,
        false,
        connectionId,
        activeWorktree.pushTarget,
        { runtimeTarget: ownerTarget }
      )
      await fetchUpstreamStatus(activeWorktreeId, activeWorktree.path, connectionId, undefined, {
        runtimeTarget: ownerTarget
      })
      return true
    } catch (error) {
      return isBackendOutcomeUnknown(error) && 'may-be-done'
    }
  }, [
    activeConnectionId,
    activeWorktree,
    activeWorktreeId,
    fetchUpstreamStatus,
    ownerTarget,
    pushBranch
  ])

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
  const handleForcePushBranch = useCallback(async (): Promise<void> => {
    if (
      !activeWorktreeId ||
      !activeWorktree?.path ||
      isForcePushingBranch ||
      isRemoteOperationActive
    ) {
      return
    }
    const connectionId = activeConnectionId ?? undefined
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
            {
              forceWithLease: true,
              pushLease: displayedPushLease(publishActionRemoteStatus),
              runtimeTarget: ownerTarget
            }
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
    isRemoteOperationActive,
    ownerTarget,
    publishActionRemoteStatus,
    pushBranch,
    setGitStatusRefreshNonce,
    setIsForcePushingBranch
  ])

  return {
    pushBeforeCreatePullRequest,
    handlePublishBranch,
    handleSyncBranch,
    handleForcePushBranch,
    isSyncingBranch,
    isForcePushingBranch
  }
}

export type ChecksPanelBranchActionsState = ReturnType<typeof useChecksPanelBranchActions>
