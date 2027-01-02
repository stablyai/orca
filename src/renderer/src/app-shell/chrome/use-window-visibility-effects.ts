import { useEffect } from 'react'
import { isPairedWebClientWindow } from '@/app-shell/chrome/desktop-window-chrome'
import { appStoreActions } from '@/store/actions'
import { isMac } from './app-window-chrome'

/** Window-visibility reactions that must run app-wide, not per-surface. */
export function useWindowVisibilityEffects(): void {
  useEffect(() => {
    const handler = (): void => {
      if (document.visibilityState === 'visible') {
        appStoreActions.refreshAllGitHub()
        appStoreActions.bumpGitHubPRVisibleRefreshGeneration()
      } else {
        appStoreActions.reportVisibleGitHubPRRefreshCandidates([], Date.now())
      }
    }
    document.addEventListener('visibilitychange', handler)
    return () => document.removeEventListener('visibilitychange', handler)
  }, [])

  // Uncovering an occluded macOS window may emit neither show nor focus; relay hidden-to-visible so main invalidates it.
  useEffect(() => {
    if (!isMac || isPairedWebClientWindow()) {
      return
    }
    const handler = (): void => {
      if (document.visibilityState !== 'visible') {
        return
      }
      window.api?.ui?.notifyWindowRevealed?.()
    }
    document.addEventListener('visibilitychange', handler)
    return () => document.removeEventListener('visibilitychange', handler)
  }, [])
}
