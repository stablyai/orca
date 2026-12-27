import { useLayoutEffect } from 'react'
import { syncSessionRestoredBannerTitleSpace } from './session-restored-banner-pane-state'
import { fitPanes } from '../viewport/mounted-pane-fit'
import type { TerminalPaneGroups } from '../controller/terminal-pane-groups'

export function useRestoredBannerTitleSpace({
  tabSurface,
  paneHost,
  titles,
  rename,
  launch,
  restoredBanner,
  mount
}: Pick<
  TerminalPaneGroups,
  'tabSurface' | 'paneHost' | 'titles' | 'rename' | 'launch' | 'restoredBanner' | 'mount'
>): void {
  const { isVisible } = tabSurface
  const { managerRef, paneCount, paneLayoutRevision } = paneHost
  const { paneTitles } = titles
  const { renamingPaneId } = rename
  const { shouldMeasureHiddenStartup } = launch
  const { sessionRestoredBannerPaneIds } = restoredBanner
  const { terminalManager } = mount
  useLayoutEffect(() => {
    const manager = managerRef.current
    if (!terminalManager || manager !== terminalManager) {
      return
    }
    const needsFit = syncSessionRestoredBannerTitleSpace({
      panes: manager.getPanes(),
      paneTitles,
      renamingPaneId,
      sessionRestoredBannerPaneIds
    })
    if (needsFit && (isVisible || shouldMeasureHiddenStartup)) {
      fitPanes(manager)
    }
  }, [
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
