import { useState, useSyncExternalStore } from 'react'
import { getAppLiveTabTitleStore } from '@/store/keyed-subscriptions/live-tab-title-store'
import { shownTabTitlesChanged, type DashboardSnapshotReuse } from './dashboard-snapshot-reuse'

function createShownTitlesWatch(reuse: DashboardSnapshotReuse): {
  getVersion: () => number
  subscribe: (listener: () => void) => () => void
} {
  const titles = getAppLiveTabTitleStore()
  let paneTitlesVersion = titles?.paneTitles.getVersion()
  let version = 0
  return {
    getVersion: () => version,
    subscribe: (listener) => {
      const check = (tabIds?: ReadonlySet<string> | null): void => {
        const nextPaneTitlesVersion = titles?.paneTitles.getVersion()
        if (
          nextPaneTitlesVersion === paneTitlesVersion &&
          !shownTabTitlesChanged(reuse, tabIds ?? undefined)
        ) {
          return
        }
        paneTitlesVersion = nextPaneTitlesVersion
        version += 1
        listener()
      }
      const stop = titles?.subscribeAny(check)
      // A title can change between the first render and this subscription.
      check()
      return () => stop?.()
    }
  }
}

/** Moves when a pane title changes, or a tab title some card shows; not for other tabs or labels. */
export function useShownTitlesVersion(reuse: DashboardSnapshotReuse): number {
  const [watch] = useState(() => createShownTitlesWatch(reuse))
  return useSyncExternalStore(watch.subscribe, watch.getVersion)
}
