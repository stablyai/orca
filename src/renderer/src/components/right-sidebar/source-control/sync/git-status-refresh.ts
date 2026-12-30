import { getRuntimeGitStatusNotingWslRefusal } from './wsl-status-refusals'
import { settleCommitNotice, settleRemoteActionNotice } from './settle-worktree-notices'
import { getRuntimeGitUpstreamStatus } from '@/runtime/source-control/git/runtime-git-sync-client'
import {
  beginBranchLineTotalStatusRequest,
  endBranchLineTotalStatusRequest,
  markBranchLineTotalStatusCompleted
} from './branch-line-total-request-gate'
import {
  clearAutomaticPushTargetUpstreamStatusCache,
  getCachedAutomaticPushTargetUpstreamStatus,
  invalidateAutomaticPushTargetUpstreamStatusCache,
  storeCachedAutomaticPushTargetUpstreamStatus
} from '@/store/slices/editor/git/push-target-upstream-refresh-cache'
import type {
  GitStatusResult,
  GitUpstreamStatus
} from '../../../../../../shared/git/status/git-status-types'
import type { EditorGitSlice } from '@/store/slices/editor/types/editor-git-slice'
import type { GitRuntimeOperationOptions } from '@/store/slices/editor/types/git-runtime-operation'
import type { RuntimeClientTarget } from '../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import type { GitPushTarget } from '../../../../../../shared/worktree/types'
import { needsUpstreamStatusFollowUp } from '../../../../../../shared/git/remotes/git-publish-target-status'
import {
  beginAutomaticUpstreamRefresh,
  beginStrictUpstreamRefresh,
  claimAutomaticUpstreamRefreshApply,
  claimAutomaticUpstreamStatusApply,
  finishAutomaticUpstreamRefresh,
  shouldApplyAutomaticUpstreamStatus,
  type AutomaticRefreshOrder
} from '@/store/slices/editor/git/git-status-refresh-ordering'

export type GitStatusRefreshDeps = {
  setGitStatus: EditorGitSlice['setGitStatus']
  updateWorktreeGitIdentity: (
    worktreeId: string,
    identity: { head?: string; branch?: string | null },
    ownerHostId: ExecutionHostId | null
  ) => void
  setUpstreamStatus: (worktreeId: string, status: GitUpstreamStatus) => void
  fetchUpstreamStatus: (
    worktreeId: string,
    worktreePath: string,
    connectionId?: string,
    pushTarget?: GitPushTarget,
    options?: GitRuntimeOperationOptions
  ) => Promise<GitUpstreamStatus | null>
}

// An unstamped desktop copy can have a null owner. Local transport can also mean direct SSH.
function statusOwnerHostId(
  target: RuntimeClientTarget,
  ownerHostId: ExecutionHostId | null,
  connectionId?: string
): ExecutionHostId | null {
  return ownerHostId ?? (target.kind === 'local' && !connectionId ? 'local' : null)
}

async function fetchAndApplyAutomaticUpstreamStatus({
  target,
  ownerHostId,
  status,
  worktreeId,
  worktreePath,
  connectionId,
  pushTarget,
  deps,
  order,
  shouldApply,
  background
}: {
  /** The worktree owner's transport. */
  target: RuntimeClientTarget
  ownerHostId: ExecutionHostId | null
  /** The answer these counts complete. */
  status: GitStatusResult
  worktreeId: string
  worktreePath: string
  connectionId?: string
  pushTarget?: GitPushTarget
  deps: GitStatusRefreshDeps
  order: AutomaticRefreshOrder
  shouldApply?: () => boolean
  background?: boolean
}): Promise<GitUpstreamStatus | null> {
  if (!shouldApplyAutomaticUpstreamStatus(worktreeId, order, shouldApply)) {
    return null
  }
  const upstreamStatus = await deps.fetchUpstreamStatus(
    worktreeId,
    worktreePath,
    connectionId,
    pushTarget,
    { runtimeTarget: target, applyUpstreamStatus: false, background, divergedProbeMode: 'fast' }
  )
  if (!upstreamStatus) {
    if (pushTarget) {
      // Invalidate failed publish-target refreshes so older automatic cache entries cannot suppress recovery.
      invalidateAutomaticPushTargetUpstreamStatusCache({
        target,
        worktreeId,
        worktreePath,
        connectionId,
        pushTarget
      })
    }
    return null
  }
  if (!claimAutomaticUpstreamStatusApply(worktreeId, order, shouldApply)) {
    return null
  }
  deps.setUpstreamStatus(worktreeId, upstreamStatus)
  settleRemoteActionNotice(worktreeId, ownerHostId, status, upstreamStatus)
  return upstreamStatus
}

export async function refreshGitStatusForWorktree({
  target,
  ownerHostId,
  worktreeId,
  worktreePath,
  connectionId,
  pushTarget,
  deps,
  request
}: {
  /** The worktree owner's transport. */
  target: RuntimeClientTarget
  /** The copy `target` answers for, read when the request starts. */
  ownerHostId: ExecutionHostId | null
  worktreeId: string
  worktreePath: string
  connectionId?: string
  pushTarget?: GitPushTarget
  deps: GitStatusRefreshDeps
  request?: {
    admissionTier?: 'interactive' | 'status' | 'background'
    reuseLineStats?: boolean
    signal?: AbortSignal
    shouldApply?: () => boolean
    onStatusAccepted?: (status: GitStatusResult) => void
    wakeWslDistro?: boolean
  }
}): Promise<void> {
  const refreshOrder = beginAutomaticUpstreamRefresh(worktreeId)
  // Every status path needs the merge base or polls omitting it will blank the total chip.
  const branchLineTotalMergeBase = beginBranchLineTotalStatusRequest(worktreeId)
  let retryBranchLineTotalIfPending = false
  try {
    const status = await getRuntimeGitStatusNotingWslRefusal(
      { target, worktreeId, worktreePath, connectionId },
      {
        admissionTier: request?.admissionTier ?? 'status',
        ...(request?.reuseLineStats === true ? { reuseLineStats: true } : {}),
        ...(request?.signal ? { signal: request.signal } : {}),
        ...(branchLineTotalMergeBase ? { branchLineTotalMergeBase } : {}),
        ...(request?.wakeWslDistro ? { wakeWslDistro: true } : {})
      }
    )

    if (!claimAutomaticUpstreamRefreshApply(worktreeId, refreshOrder, request?.shouldApply)) {
      retryBranchLineTotalIfPending = true
      return
    }

    markBranchLineTotalStatusCompleted(worktreeId, branchLineTotalMergeBase)
    deps.setGitStatus(worktreeId, status, statusOwnerHostId(target, ownerHostId, connectionId))
    // Read shell-driven branch changes from git status --branch without another worktree-list poll.
    deps.updateWorktreeGitIdentity(
      worktreeId,
      {
        head: status.head,
        // Detached HEAD needs explicit null to clear any stale branch name.
        branch: status.branch ?? (status.head ? null : undefined)
      },
      ownerHostId
    )
    settleCommitNotice({ target, worktreeId, worktreePath, connectionId }, ownerHostId, status)
    request?.onStatusAccepted?.(status)
    if (
      status.upstreamStatus &&
      !needsUpstreamStatusFollowUp(status.upstreamStatus, pushTarget, 'fast')
    ) {
      if (claimAutomaticUpstreamStatusApply(worktreeId, refreshOrder, request?.shouldApply)) {
        deps.setUpstreamStatus(worktreeId, status.upstreamStatus)
        settleRemoteActionNotice(worktreeId, ownerHostId, status, status.upstreamStatus)
      }
      return
    }
    if (pushTarget) {
      // Use Orca's explicit publish target for PR-created worktrees rather than Git's configured upstream.
      const cachedUpstreamStatus = getCachedAutomaticPushTargetUpstreamStatus({
        target,
        worktreeId,
        worktreePath,
        connectionId,
        pushTarget,
        status
      })
      if (cachedUpstreamStatus) {
        // Cache hits skip subprocesses; retain fresher status already written by push/fetch actions.
        return
      }
      const upstreamStatus = await fetchAndApplyAutomaticUpstreamStatus({
        target,
        ownerHostId,
        status,
        worktreeId,
        worktreePath,
        connectionId,
        pushTarget,
        deps,
        order: refreshOrder,
        shouldApply: request?.shouldApply,
        background: request?.admissionTier === 'background'
      })
      if (upstreamStatus) {
        // Briefly reuse unchanged automatic comparisons because explicit targets require several Git subprocesses.
        storeCachedAutomaticPushTargetUpstreamStatus(
          {
            target,
            worktreeId,
            worktreePath,
            connectionId,
            pushTarget,
            status
          },
          upstreamStatus
        )
      }
      return
    }
    await fetchAndApplyAutomaticUpstreamStatus({
      target,
      ownerHostId,
      status,
      worktreeId,
      worktreePath,
      connectionId,
      pushTarget,
      deps,
      order: refreshOrder,
      shouldApply: request?.shouldApply,
      background: request?.admissionTier === 'background'
    })
  } catch (error) {
    if (request?.signal?.aborted) {
      retryBranchLineTotalIfPending = true
    }
    throw error
  } finally {
    endBranchLineTotalStatusRequest(worktreeId, branchLineTotalMergeBase, {
      retryIfPending: retryBranchLineTotalIfPending
    })
    finishAutomaticUpstreamRefresh(worktreeId)
  }
}

export async function refreshGitStatusForWorktreeStrict({
  target,
  ownerHostId,
  worktreeId,
  worktreePath,
  connectionId,
  pushTarget,
  deps
}: {
  /** The worktree owner's transport. */
  target: RuntimeClientTarget
  /** The copy `target` answers for, read when the request starts. */
  ownerHostId: ExecutionHostId | null
  worktreeId: string
  worktreePath: string
  connectionId?: string
  pushTarget?: GitPushTarget
  deps: Omit<GitStatusRefreshDeps, 'fetchUpstreamStatus'> & {
    fetchUpstreamStatus?: GitStatusRefreshDeps['fetchUpstreamStatus']
  }
}): Promise<{ status: GitStatusResult; upstreamStatus: GitUpstreamStatus }> {
  beginStrictUpstreamRefresh(worktreeId)
  clearAutomaticPushTargetUpstreamStatusCache()
  const strictBranchLineTotalMergeBase = beginBranchLineTotalStatusRequest(worktreeId)
  let status: GitStatusResult
  try {
    status = await getRuntimeGitStatusNotingWslRefusal(
      {
        target,
        worktreeId,
        worktreePath,
        connectionId
      },
      {
        admissionTier: 'interactive',
        // User-triggered reconciliation bypasses automatic polling's no-upstream backoff.
        bypassEffectiveUpstreamNegativeCache: true,
        // Keep the total gate after commit/push so missing totals cannot blank the updated chip.
        ...(strictBranchLineTotalMergeBase
          ? { branchLineTotalMergeBase: strictBranchLineTotalMergeBase }
          : {})
      }
    )

    markBranchLineTotalStatusCompleted(worktreeId, strictBranchLineTotalMergeBase)
    deps.setGitStatus(worktreeId, status, statusOwnerHostId(target, ownerHostId, connectionId))
  } finally {
    endBranchLineTotalStatusRequest(worktreeId, strictBranchLineTotalMergeBase)
  }
  // Read shell-driven branch changes from git status --branch without another worktree-list poll.
  deps.updateWorktreeGitIdentity(
    worktreeId,
    {
      head: status.head,
      // Detached HEAD needs explicit null to clear any stale branch name.
      branch: status.branch ?? (status.head ? null : undefined)
    },
    ownerHostId
  )
  settleCommitNotice({ target, worktreeId, worktreePath, connectionId }, ownerHostId, status)
  if (
    status.upstreamStatus &&
    !needsUpstreamStatusFollowUp(status.upstreamStatus, pushTarget, 'exact')
  ) {
    deps.setUpstreamStatus(worktreeId, status.upstreamStatus)
    settleRemoteActionNotice(worktreeId, ownerHostId, status, status.upstreamStatus)
    return { status, upstreamStatus: status.upstreamStatus }
  }
  const upstreamStatus = await getRuntimeGitUpstreamStatus(
    { target, worktreeId, worktreePath, connectionId },
    pushTarget
  )
  deps.setUpstreamStatus(worktreeId, upstreamStatus)
  settleRemoteActionNotice(worktreeId, ownerHostId, status, upstreamStatus)
  return { status, upstreamStatus }
}
