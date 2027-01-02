import { useEffect, useRef } from 'react'
import { setBranchLineTotalMergeBase } from './branch-line-total-request-gate'
import type { SourceControlWorktreeContext } from '../listing/use-worktree-context'

export function useSourceControlBranchLineTotalGate({
  activeWorktreeId,
  branchSummary,
  isBranchVisible,
  isFolder,
  onMergeBaseReady
}: {
  activeWorktreeId: string | null
  branchSummary: SourceControlWorktreeContext['branchSummary']
  isBranchVisible: boolean
  isFolder: boolean
  onMergeBaseReady?: () => void
}): void {
  // Omitting the merge-base OID skips the host’s ranged diff, keeping hidden chips free of background work.
  const requestedBranchLineTotalMergeBase =
    isBranchVisible && !isFolder && branchSummary?.status === 'ready'
      ? branchSummary.mergeBase
      : null
  const onMergeBaseReadyRef = useRef(onMergeBaseReady)
  const publishedMergeBaseRef = useRef<string | null>(null)
  // Kept current from an effect, not render; the merge-base effect below outlives renders.
  useEffect(() => {
    onMergeBaseReadyRef.current = onMergeBaseReady
  })
  useEffect(() => {
    if (!activeWorktreeId) {
      return
    }
    setBranchLineTotalMergeBase(activeWorktreeId, requestedBranchLineTotalMergeBase)
    const previousMergeBase = publishedMergeBaseRef.current
    publishedMergeBaseRef.current = requestedBranchLineTotalMergeBase
    // A status read that started before compare was ready omitted the total; ask again now.
    if (
      requestedBranchLineTotalMergeBase &&
      requestedBranchLineTotalMergeBase !== previousMergeBase
    ) {
      onMergeBaseReadyRef.current?.()
    }
    return () => {
      setBranchLineTotalMergeBase(activeWorktreeId, null)
      publishedMergeBaseRef.current = null
    }
  }, [activeWorktreeId, requestedBranchLineTotalMergeBase])
}
