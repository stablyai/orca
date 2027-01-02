import { WorktreeSidebarDropIndicator } from '../drag/WorktreeSidebarDropIndicator'
import type { useWorktreeDragRuntime } from '../drag/use-runtime'
import type { useWorktreeSidebarHeaderDrag } from '../drag/use-header-drag'

export function renderWorktreeSidebarDropIndicators(args: {
  headerDrag: ReturnType<typeof useWorktreeSidebarHeaderDrag>
  worktreeDragState: ReturnType<typeof useWorktreeDragRuntime>['worktreeDragState']
}): React.ReactNode {
  const { headerDrag, worktreeDragState } = args
  const { dropRegionTop, dropRegionBottom } = headerDrag.repoDrag.state
  return (
    <>
      {/* Painted before the rows so they stay on top of the lit group. */}
      {dropRegionTop !== null && dropRegionBottom !== null ? (
        <div
          role="presentation"
          className="pointer-events-none absolute left-0 right-0 rounded-md bg-worktree-sidebar-accent ring-1 ring-worktree-sidebar-ring/40"
          style={{ top: `${dropRegionTop}px`, height: `${dropRegionBottom - dropRegionTop}px` }}
        />
      ) : null}
      {headerDrag.repoDrag.state.draggingRepoId !== null &&
      headerDrag.repoDrag.state.dropIndicatorY !== null ? (
        <WorktreeSidebarDropIndicator y={headerDrag.repoDrag.state.dropIndicatorY} />
      ) : null}
      {headerDrag.canReorderProjectGroupHeaders &&
      headerDrag.projectGroupDrag.state.draggingGroupId !== null &&
      headerDrag.projectGroupDrag.state.dropIndicatorY !== null ? (
        <WorktreeSidebarDropIndicator y={headerDrag.projectGroupDrag.state.dropIndicatorY} />
      ) : null}
      {headerDrag.hostDrag.state.draggingHostId !== null &&
      headerDrag.hostDrag.state.dropIndicatorY !== null ? (
        <WorktreeSidebarDropIndicator
          y={headerDrag.hostDrag.state.dropIndicatorY}
          className="z-40"
        />
      ) : null}
      {worktreeDragState.draggingWorktreeId !== null &&
      worktreeDragState.dropIndicatorY !== null ? (
        <WorktreeSidebarDropIndicator y={worktreeDragState.dropIndicatorY} />
      ) : null}
    </>
  )
}
