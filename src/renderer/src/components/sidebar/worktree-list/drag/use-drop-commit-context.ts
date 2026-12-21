import { useMemo } from 'react'
import type { WorkspaceStatusDefinition } from '../../../../../../shared/worktree/types'
import type { WorktreeDropCommitContext } from './drop-commit-context'
import type { useWorktreeDragRuntime } from './use-runtime'
import type { useWorktreeDragSession } from './use-session'
import type { useWorktreeLineageDropCommit } from './use-lineage-drop-commit'

export function useWorktreeDropCommitContext(args: {
  scrollRef: React.RefObject<HTMLDivElement | null>
  workspaceStatuses: readonly WorkspaceStatusDefinition[]
  session: ReturnType<typeof useWorktreeDragSession>
  lineageDrop: ReturnType<typeof useWorktreeLineageDropCommit>
  runtime: ReturnType<typeof useWorktreeDragRuntime>
  onMoveWorktreesToStatus: WorktreeDropCommitContext['onMoveWorktreesToStatus']
  onMoveWorktreesToStatusAtIndex: WorktreeDropCommitContext['onMoveWorktreesToStatusAtIndex']
  onReorderWorktrees: WorktreeDropCommitContext['onReorderWorktrees']
  onPinWorktrees: WorktreeDropCommitContext['onPinWorktrees']
}): WorktreeDropCommitContext {
  const { scrollRef, workspaceStatuses, session, lineageDrop, runtime } = args
  const {
    onMoveWorktreesToStatus,
    onMoveWorktreesToStatusAtIndex,
    onReorderWorktrees,
    onPinWorktrees
  } = args
  const { worktreePointerDragRef } = runtime
  const { worktreeDragSessionRef } = session
  return useMemo<WorktreeDropCommitContext>(() => {
    // Read confirmed copies at drop time because IDs alone also name other-host twins.
    const draggedCopies = () =>
      worktreePointerDragRef.current?.draggedCopies ?? worktreeDragSessionRef.current?.draggedCopies
    const sourceGroupKey = () =>
      worktreePointerDragRef.current?.sourceGroupKey ??
      worktreeDragSessionRef.current?.sourceGroupKey
    return {
      scrollRef,
      workspaceStatuses,
      getWorktreeDragGroups: session.getWorktreeDragGroups,
      getWorktreeDragUnitGroups: session.getWorktreeDragUnitGroups,
      computeWorktreeDrop: session.computeWorktreeDrop,
      computeWorktreeStatusDrop: session.computeWorktreeStatusDrop,
      computeWorktreeClosedUpOffsets: session.computeWorktreeClosedUpOffsets,
      refreshWorktreeDragSession: session.refreshWorktreeDragSession,
      getEligibleLineageDropTarget: lineageDrop.getEligibleLineageDropTarget,
      commitWorktreeLineageParentDrop: lineageDrop.commitWorktreeLineageParentDrop,
      captureParentRetention: lineageDrop.captureParentRetention,
      clearReorderedWorktreeParents: lineageDrop.clearReorderedWorktreeParents,
      clearWorktreeDrag: runtime.clearWorktreeDrag,
      onMoveWorktreesToStatus: (worktreeIds, status) =>
        onMoveWorktreesToStatus(worktreeIds, status, draggedCopies()),
      onMoveWorktreesToStatusAtIndex: (drop) =>
        onMoveWorktreesToStatusAtIndex({
          ...drop,
          sourceGroupKey: drop.sourceGroupKey ?? sourceGroupKey(),
          draggedCopies: draggedCopies()
        }),
      onReorderWorktrees: (reorder) =>
        onReorderWorktrees({ ...reorder, draggedCopies: draggedCopies() }),
      onPinWorktrees: (worktreeIds) => onPinWorktrees(worktreeIds, draggedCopies())
    }
  }, [
    lineageDrop.clearReorderedWorktreeParents,
    lineageDrop.commitWorktreeLineageParentDrop,
    lineageDrop.getEligibleLineageDropTarget,
    onMoveWorktreesToStatus,
    onMoveWorktreesToStatusAtIndex,
    onPinWorktrees,
    onReorderWorktrees,
    runtime.clearWorktreeDrag,
    scrollRef,
    lineageDrop.captureParentRetention,
    session.computeWorktreeDrop,
    session.computeWorktreeStatusDrop,
    session.computeWorktreeClosedUpOffsets,
    session.refreshWorktreeDragSession,
    session.getWorktreeDragGroups,
    session.getWorktreeDragUnitGroups,
    workspaceStatuses,
    worktreeDragSessionRef,
    worktreePointerDragRef
  ])
}
