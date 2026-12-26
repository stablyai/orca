import { useEffect } from 'react'
import { isWindowVisible } from '@/lib/window-activity/window-visibility-interval'
import type { SourceControlStoreActions } from '../listing/use-store-actions'
import type { SourceControlWorktreeContext } from '../listing/use-worktree-context'

export function useSourceControlReviewPushTarget({
  activeWorktree,
  activeWorktreeId,
  ensureHostedReviewPushTarget,
  hasResolvableReviewPushTargetLink,
  isBranchVisible,
  isFolder,
  renamedBranchPR
}: {
  activeWorktree: SourceControlWorktreeContext['activeWorktree']
  activeWorktreeId: string | null
  ensureHostedReviewPushTarget: SourceControlStoreActions['ensureHostedReviewPushTarget']
  hasResolvableReviewPushTargetLink: boolean
  isBranchVisible: boolean
  isFolder: boolean
  renamedBranchPR: number | null
}): void {
  useEffect(() => {
    if (
      !isWindowVisible() ||
      !isBranchVisible ||
      isFolder ||
      !activeWorktreeId ||
      activeWorktree?.pushTarget ||
      !hasResolvableReviewPushTargetLink
    ) {
      return
    }
    void ensureHostedReviewPushTarget(activeWorktreeId, renamedBranchPR)
  }, [
    activeWorktree?.pushTarget,
    activeWorktreeId,
    ensureHostedReviewPushTarget,
    hasResolvableReviewPushTargetLink,
    isBranchVisible,
    isFolder,
    renamedBranchPR
  ])
}
