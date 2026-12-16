import { activateGridCellFromFocus } from '@/lib/workspace/grid-view/grid-view-focus-activation'
import { focusActiveGridCell } from './focus-active-grid-cell'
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
import { GridViewCellContext } from '@/lib/workspace/grid-view/grid-view-cell-context'
import { useReleasedLayoutInputs } from './released-layout-inputs'
import { layoutHoldsOnlyOverlayViews } from './released-layout-eligibility'
import { useHasUnparkedEditorSlot } from './unparked-editor-slot-presence'
import { useIsQuickCommandEditorOpen } from '../../tab-bar/quick-commands/quick-command-editor-presence'
import { WorkspacePaneOverlayLayers } from './WorkspacePaneOverlayLayers'
import type { TerminalPrewarmStage } from '../worktree-prewarm/terminal-worktree-prewarm'

export const WorktreeSplitSurface = React.memo(function WorktreeSplitSurface({
  worktreeId,
  worktreePath,
  layout,
  focusedGroupId,
  isVisible,
  cellStyle,
  onCellPointerDown,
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
  /** Grid view: places this surface in its cell instead of filling the workbench. */
  cellStyle?: React.CSSProperties
  onCellPointerDown?: (worktreeId: string) => void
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

  return (
    <div
      className={
        isVisible
          ? 'absolute inset-0 flex'
          : shouldKeepPaintable
            ? 'absolute inset-0 flex opacity-0 pointer-events-none'
            : 'absolute inset-0 hidden'
      }
      style={cellStyle}
      onPointerDownCapture={onCellPointerDown ? () => onCellPointerDown(worktreeId) : undefined}
      // Focus reaching a cell another way (Tab, assistive tech) makes it the active one too, but
      // only right after user input: focus that moves by itself never switches the active cell.
      // A refused move hands DOM focus back to the active cell, so typing still reaches it.
      onFocusCapture={
        onCellPointerDown
          ? () => {
              if (!activateGridCellFromFocus(worktreeId)) {
                focusActiveGridCell()
              }
            }
          : undefined
      }
      inert={!isVisible}
      aria-hidden={!isVisible}
      data-workspace-surface-id={worktreeId}
    >
      <GridViewCellContext.Provider value={cellStyle !== undefined}>
        {surfaceReleased ? null : (
          <TabGroupSplitLayout
            layout={layout}
            worktreeId={worktreeId}
            focusedGroupId={focusedGroupId}
            isWorktreeActive={isVisible}
          />
        )}
        <WorkspacePaneOverlayLayers
          worktreeId={worktreeId}
          worktreePath={worktreePath}
          isVisible={isVisible}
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
      </GridViewCellContext.Provider>
    </div>
  )
})
