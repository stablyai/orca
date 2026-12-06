import React, { useMemo } from 'react'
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
import { useIsQuickCommandEditorOpen } from '../../tab-bar/quick-commands/quick-command-editor-presence'
import { WorkspacePaneOverlayLayers } from './WorkspacePaneOverlayLayers'
import type { TerminalPrewarmStage } from '../worktree-prewarm/terminal-worktree-prewarm'

export const WorktreeSplitSurface = React.memo(function WorktreeSplitSurface({
  worktreeId,
  worktreePath,
  layout,
  focusedGroupId,
  isVisible,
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
  const { tabCount, groups } = useReleasedLayoutInputs(worktreeId, releaseGateOpen)
  // Closing the dialog must re-check release; the eligibility read itself is outside React.
  const quickCommandEditorOpen = useIsQuickCommandEditorOpen(worktreeId)
  const surfaceReleased = useMemo(
    () =>
      releaseGateOpen &&
      !quickCommandEditorOpen &&
      tabCount > 0 &&
      layoutHoldsOnlyOverlayViews(worktreeId, groups ?? []),
    [releaseGateOpen, quickCommandEditorOpen, tabCount, groups, worktreeId]
  )
  const shouldKeepPaintable = shouldKeepHiddenWorktreeSurfacePaintable({
    // A mount-stage prewarm stays display:none so its style/layout cost lands in a later task.
    shouldMeasureHiddenWorktree: shouldMeasureHiddenWorktree && prewarmStage !== 'mount',
    needsBrowserGuestPaint
  })
  const hasAnchoredTerminal = activityTerminalPortals.some(
    (target) => target.worktreeId === worktreeId && target.anchor
  )

  return (
    <div
      className={
        hasAnchoredTerminal
          ? 'contents'
          : isVisible
            ? 'absolute inset-0 flex'
            : shouldKeepPaintable
              ? 'absolute inset-0 flex opacity-0 pointer-events-none'
              : 'absolute inset-0 hidden'
      }
      inert={!isVisible && !hasAnchoredTerminal}
      aria-hidden={!isVisible && !hasAnchoredTerminal}
      data-workspace-surface-id={worktreeId}
    >
      <div
        inert={hasAnchoredTerminal}
        aria-hidden={hasAnchoredTerminal}
        className={
          hasAnchoredTerminal ? 'pointer-events-none absolute inset-0 flex opacity-0' : 'contents'
        }
      >
        {surfaceReleased ? null : (
          <TabGroupSplitLayout
            layout={layout}
            worktreeId={worktreeId}
            focusedGroupId={focusedGroupId}
            isWorktreeActive={isVisible && !hasAnchoredTerminal}
          />
        )}
      </div>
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
    </div>
  )
})
