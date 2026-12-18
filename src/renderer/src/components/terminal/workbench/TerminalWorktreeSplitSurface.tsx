import React from 'react'
import type { TabGroupLayoutNode } from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import type { ActivityTerminalPortalTarget } from '../../activity/terminal-portal/activity-terminal-portal'
import {
  useBrowserGuestPaintRetention,
  useWorktreeBrowserPageIds
} from '../../browser-pane/host-guest/retention/browser-guest-paint-retention'
import {
  shouldKeepHiddenWorktreeSurfacePaintable,
  shouldMountRetainedBrowserOverlay
} from '../../browser-pane/host-guest/retention/browser-worktree-surface-paintability'
import TabGroupSplitLayout from '../../tab-group/TabGroupSplitLayout'
import { useReleasedLayoutInputs } from './released-layout-inputs'
import { layoutHoldsOnlyOverlayViews } from './released-layout-eligibility'
import { useHasUnparkedEditorSlot } from './unparked-editor-slot-presence'
import { useIsQuickCommandEditorOpen } from '../../tab-bar/quick-commands/quick-command-editor-presence'
import { WorkspacePaneOverlayLayers } from './WorkspacePaneOverlayLayers'
import type { TerminalPrewarmStage } from '../worktree-prewarm/terminal-worktree-prewarm'
import type { WorkspaceGridViewCellRect } from '@/lib/workspace/grid-view/workspace-grid-view-cell-rects'
import { WorkspaceGridViewCellHeader } from '../../workspace-grid-view/WorkspaceGridViewCellHeader'
import {
  focusWorkspaceGridViewCellOnFocus,
  focusWorkspaceGridViewCellOnPointerDown,
  workspaceGridViewCellClassName,
  workspaceGridViewCellStyle,
  workspaceGridViewCellWindowCorners
} from '../../workspace-grid-view/workspace-grid-view-cell-frame'

export const WorktreeSplitSurface = React.memo(function WorktreeSplitSurface({
  worktreeId,
  worktreePath,
  layout,
  focusedGroupId,
  isVisible,
  isFocused = isVisible,
  gridViewCellRect = null,
  shouldMeasureHiddenWorktree,
  prewarmStage,
  shouldColdParkTerminalPanes,
  isForceParked,
  activityTerminalPortals,
  backgroundMountTabIds,
  hasPendingBackgroundMounts,
  activationDeferredMountTabIds
}: {
  worktreeId: string
  worktreePath: string
  layout: TabGroupLayoutNode
  focusedGroupId?: string
  isVisible: boolean
  /** False for a grid view member that is on screen but does not own keyboard focus. */
  isFocused?: boolean
  /** Set while this workspace is one cell of the grid view. */
  gridViewCellRect?: WorkspaceGridViewCellRect | null
  shouldMeasureHiddenWorktree: boolean
  /** Hover intent: mount, then lay out, then render the revealable terminals while hidden. */
  prewarmStage: TerminalPrewarmStage | null
  shouldColdParkTerminalPanes: boolean
  isForceParked: boolean
  activityTerminalPortals: ActivityTerminalPortalTarget[]
  backgroundMountTabIds: ReadonlySet<string> | null
  /** A restriction admission still has tabs to warm; a drained one no longer holds hidden overlays unmounted. */
  hasPendingBackgroundMounts: boolean
  activationDeferredMountTabIds: ReadonlySet<string> | null
}): React.JSX.Element {
  const browserPageIds = useWorktreeBrowserPageIds(worktreeId)
  const needsBrowserGuestPaint = useBrowserGuestPaintRetention(browserPageIds)
  // Allowlist: only views drawn outside the layout (terminals restore from parking snapshots, chats stay mounted).
  // Keyed on membership, not the tab array: title updates replace the array but never a tab's content type.
  const releaseGateOpen =
    shouldColdParkTerminalPanes && !isForceParked && browserPageIds.length === 0
  const { groups } = useReleasedLayoutInputs(worktreeId, releaseGateOpen)
  // Closing the dialog or finishing editor parking must re-check release; eligibility reads itself outside React.
  const quickCommandEditorOpen = useIsQuickCommandEditorOpen(worktreeId)
  const hasUnparkedEditor = useHasUnparkedEditorSlot(worktreeId, releaseGateOpen)
  const surfaceReleased =
    releaseGateOpen &&
    !quickCommandEditorOpen &&
    !hasUnparkedEditor &&
    layoutHoldsOnlyOverlayViews(worktreeId, groups ?? [])
  const shouldKeepPaintable = shouldKeepHiddenWorktreeSurfacePaintable({
    // A mount-stage prewarm stays display:none so its style/layout cost lands in a later task.
    shouldMeasureHiddenWorktree: shouldMeasureHiddenWorktree && prewarmStage !== 'mount',
    needsBrowserGuestPaint
  })

  const gridViewCell = isVisible ? gridViewCellRect : null

  // Why the header slot is always first: entering or leaving the grid view must not change the
  // children's positions, or React would remount the group tree and every live terminal pane.
  return (
    <div
      className={
        gridViewCell
          ? workspaceGridViewCellClassName(gridViewCell)
          : isVisible
            ? 'absolute inset-0 flex'
            : shouldKeepPaintable
              ? 'absolute inset-0 flex opacity-0 pointer-events-none'
              : 'absolute inset-0 hidden'
      }
      style={gridViewCell ? workspaceGridViewCellStyle(gridViewCell) : undefined}
      data-workspace-grid-view-cell={gridViewCell ? worktreeId : undefined}
      inert={!isVisible}
      aria-hidden={!isVisible}
      data-workspace-surface-id={worktreeId}
      onPointerDownCapture={
        gridViewCell && !isFocused
          ? (event) => focusWorkspaceGridViewCellOnPointerDown(event.target, worktreeId)
          : undefined
      }
      onFocusCapture={
        gridViewCell && !isFocused
          ? (event) => focusWorkspaceGridViewCellOnFocus(event.target, worktreeId)
          : undefined
      }
    >
      {gridViewCell ? (
        <WorkspaceGridViewCellHeader
          workspaceId={worktreeId}
          workspacePath={worktreePath}
          isFocused={isFocused}
          windowCorners={workspaceGridViewCellWindowCorners(gridViewCell)}
        />
      ) : null}
      {surfaceReleased ? null : (
        <TabGroupSplitLayout
          layout={layout}
          worktreeId={worktreeId}
          focusedGroupId={focusedGroupId}
          isWorktreeActive={isVisible}
          isWorktreeFocused={isFocused}
          touchesWindowTop={!gridViewCell}
        />
      )}
      <WorkspacePaneOverlayLayers
        worktreeId={worktreeId}
        worktreePath={worktreePath}
        isVisible={isVisible}
        isFocused={isFocused}
        shouldMeasureHiddenWorktree={shouldMeasureHiddenWorktree}
        hiddenTerminalPrewarm={prewarmStage === 'mount' ? null : prewarmStage}
        shouldColdParkTerminalPanes={shouldColdParkTerminalPanes}
        isForceParked={isForceParked}
        activityTerminalPortals={activityTerminalPortals}
        backgroundMountTabIds={backgroundMountTabIds}
        activationDeferredMountTabIds={activationDeferredMountTabIds}
        surfaceReleased={surfaceReleased}
        mountRetainedBrowserOverlay={shouldMountRetainedBrowserOverlay({
          isWorktreeVisible: isVisible,
          hasDeferredBackgroundMounts: hasPendingBackgroundMounts,
          needsBrowserGuestPaint
        })}
        mountEmulatorOverlay={isVisible || !hasPendingBackgroundMounts}
        useWindowChatSurface
      />
    </div>
  )
})
