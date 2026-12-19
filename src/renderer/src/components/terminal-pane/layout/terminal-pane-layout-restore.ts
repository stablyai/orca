import type { PaneManager } from '@/lib/pane-manager/pane-manager'
import { shouldPreserveEditableFocus } from '@/lib/text-input/focus/editable-focus-preservation'
import { notifyMenuTerminalSurface } from '../input/focus/terminal-menu-handoff'
import { isMenuTerminalSelection } from '../input/focus/terminal-menu-selection'
import { applyExpandedLayoutTo } from './expand/expanded-pane-layout'
import { replayTerminalLayout } from './terminal-layout-replay'
import type { UseTerminalPaneLifecycleDeps } from '../mounting/terminal-pane-lifecycle-types'
import type { PtyConnectionDeps } from '../pty-connection/pty-connection-deps'
import { mapRestoredPaneTitlesByPaneId } from '../titles/restored-pane-titles'
import { replayLayoutWithOneShotParkIntent } from '../parking/one-shot-park-replay'

export function restoreTerminalPaneLayout(args: {
  manager: PaneManager
  deps: Pick<
    UseTerminalPaneLifecycleDeps,
    | 'tabId'
    | 'isActive'
    | 'initialLayoutRef'
    | 'managerRef'
    | 'containerRef'
    | 'expandedStyleSnapshotRef'
    | 'setExpandedPane'
    | 'setPaneTitles'
    | 'paneTitlesRef'
  >
  ptyDeps: Pick<PtyConnectionDeps, 'mountFollowsTerminalPark'>
}): Map<string, number> {
  const { manager, deps, ptyDeps } = args
  const { initialLayoutRef, isActive, managerRef } = deps
  const focus =
    isActive &&
    !isMenuTerminalSelection(deps.tabId) &&
    !shouldPreserveEditableFocus(document.activeElement)
  const restoredPaneByLeafId = replayLayoutWithOneShotParkIntent(ptyDeps, () =>
    replayTerminalLayout(manager, initialLayoutRef.current, focus)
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
    manager.setActivePane(restoredActivePaneId, { focus })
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
  notifyMenuTerminalSurface(deps.tabId)
  return restoredPaneByLeafId
}
