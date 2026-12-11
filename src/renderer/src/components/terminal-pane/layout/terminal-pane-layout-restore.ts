import type { PaneManager } from '@/lib/pane-manager/pane-manager'
import { applyExpandedLayoutTo } from './expand/expanded-pane-layout'
import { replayTerminalLayout } from './terminal-layout-replay'
import { restoreScrollbackBuffers } from '../snapshots/saved-terminal-output-replay'
import type { TerminalPaneLifecycleRefs } from '../mounting/use-terminal-pane-lifecycle-refs'
import type { UseTerminalPaneLifecycleDeps } from '../mounting/terminal-pane-lifecycle-types'
import type { PtyConnectionDeps } from '../pty-connection/pty-connection-deps'
import { resolveParkRevealLiveTuiLeafIds } from '../parking/lifecycle/park-reveal-live-tui-leaves'
import { mapRestoredPaneTitlesByPaneId } from '../titles/restored-pane-titles'
import { replayLayoutWithOneShotParkIntent } from '../parking/one-shot-park-replay'

export function restoreTerminalPaneLayout(args: {
  manager: PaneManager
  deps: UseTerminalPaneLifecycleDeps
  refs: TerminalPaneLifecycleRefs
  ptyDeps: PtyConnectionDeps
  initialLayoutHadBuffers: boolean
}): Map<string, number> {
  const { manager, deps, refs, ptyDeps } = args
  const { initialLayoutRef, isActive, managerRef } = deps
  // Read before replay consumes the one-shot park intent.
  const liveAltScreenLeafIds = resolveParkRevealLiveTuiLeafIds(
    ptyDeps.mountFollowsTerminalPark,
    initialLayoutRef.current.ptyIdsByLeafId
  )
  const restoredPaneByLeafId = replayLayoutWithOneShotParkIntent(ptyDeps, () =>
    replayTerminalLayout(manager, initialLayoutRef.current, isActive)
  )
  // History comes only from the terminal's host (L236), never the window's copy.
  restoreScrollbackBuffers(
    manager,
    undefined,
    restoredPaneByLeafId,
    deps.replayingPanesRef,
    refs.restoredViewportBlankingPanesRef,
    liveAltScreenLeafIds
  )
  const restoredTitles = mapRestoredPaneTitlesByPaneId(
    initialLayoutRef.current.titlesByLeafId,
    restoredPaneByLeafId
  )
  if (Object.keys(restoredTitles).length > 0) {
    deps.setPaneTitles((prev) => ({ ...prev, ...restoredTitles }))
    deps.paneTitlesRef.current = { ...deps.paneTitlesRef.current, ...restoredTitles }
  }
  const restoredActivePaneId =
    (initialLayoutRef.current.activeLeafId
      ? restoredPaneByLeafId.get(initialLayoutRef.current.activeLeafId)
      : null) ??
    manager.getActivePane()?.id ??
    manager.getPanes()[0]?.id ??
    null
  if (restoredActivePaneId !== null) {
    manager.setActivePane(restoredActivePaneId, { focus: isActive })
  }
  const restoredExpandedPaneId = initialLayoutRef.current.expandedLeafId
    ? (restoredPaneByLeafId.get(initialLayoutRef.current.expandedLeafId) ?? null)
    : null
  if (restoredExpandedPaneId !== null && manager.getPanes().length > 1) {
    deps.setExpandedPane(restoredExpandedPaneId)
    applyExpandedLayoutTo(restoredExpandedPaneId, {
      managerRef,
      containerRef: deps.containerRef,
      expandedStyleSnapshotRef: deps.expandedStyleSnapshotRef
    })
  } else {
    deps.setExpandedPane(null)
  }
  return restoredPaneByLeafId
}
