import { useEffect } from 'react'
import { pruneSessionRestoredBannerPaneIds } from './session-restored-banner-pane-state'
import type { TerminalPaneGroups } from '../controller/terminal-pane-groups'

export function useRestoredBannerPanePruning({
  paneHost,
  restoredBanner,
  mount
}: Pick<TerminalPaneGroups, 'paneHost' | 'restoredBanner' | 'mount'>): void {
  const { managerRef, paneCount } = paneHost
  const { setSessionRestoredBannerPaneIds } = restoredBanner
  const { terminalManager } = mount
  useEffect(() => {
    const manager = managerRef.current
    if (!terminalManager || manager !== terminalManager) {
      return
    }
    setSessionRestoredBannerPaneIds((previous) => {
      const next = pruneSessionRestoredBannerPaneIds(previous, manager.getPanes())
      return next === previous ? previous : next
    })
  }, [terminalManager, paneCount, managerRef, setSessionRestoredBannerPaneIds])
}
