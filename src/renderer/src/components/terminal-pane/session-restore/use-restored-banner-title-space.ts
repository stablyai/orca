import { useLayoutEffect } from 'react'
import { syncSessionRestoredBannerTitleSpace } from './session-restored-banner-pane-state'
import { fitPanes } from '../viewport/mounted-pane-fit'
import { showsSplitPaneHeaders } from '../titles/split-pane-header-mode'
import type { TerminalPaneMountedController } from '../mounting/use-terminal-pane-lifecycle-stage'

export function useRestoredBannerTitleSpace({
  expandedPaneId,
  isolatedPaneKey,
  isVisible,
  managerRef,
  terminalManager,
  paneCount,
  paneLayoutRevision,
  paneTitles,
  renamingPaneId,
  sessionRestoredBannerPaneIds,
  shouldMeasureHiddenStartup
}: Pick<
  TerminalPaneMountedController,
  | 'expandedPaneId'
  | 'isolatedPaneKey'
  | 'isVisible'
  | 'managerRef'
  | 'terminalManager'
  | 'paneCount'
  | 'paneLayoutRevision'
  | 'paneTitles'
  | 'renamingPaneId'
  | 'sessionRestoredBannerPaneIds'
  | 'shouldMeasureHiddenStartup'
>): void {
  useLayoutEffect(() => {
    const manager = managerRef.current
    if (!terminalManager || manager !== terminalManager) {
      return
    }
    const needsFit = syncSessionRestoredBannerTitleSpace({
      panes: manager.getPanes(),
      paneTitles,
      renamingPaneId,
      sessionRestoredBannerPaneIds,
      isSplit: showsSplitPaneHeaders({ paneCount, expandedPaneId, isolatedPaneKey })
    })
    if (needsFit && (isVisible || shouldMeasureHiddenStartup)) {
      fitPanes(manager)
    }
  }, [
    expandedPaneId,
    isolatedPaneKey,
    paneCount,
    paneLayoutRevision,
    paneTitles,
    renamingPaneId,
    sessionRestoredBannerPaneIds,
    isVisible,
    shouldMeasureHiddenStartup,
    managerRef,
    terminalManager
  ])
}
