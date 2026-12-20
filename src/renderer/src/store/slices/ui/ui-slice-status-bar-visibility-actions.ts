import { DEFAULT_STATUS_BAR_ITEMS } from '../../../../../shared/status-bar/status-bar-defaults'
import { isStatusBarUsageProvider } from '../../../../../shared/status-bar/status-bar-usage-display'
import type { StatusBarItem } from '../../../../../shared/ui-chrome/ui-chrome-types'
import type { UISlice, UISliceGet, UISliceSet } from './ui-slice-contract'

export function createStatusBarVisibilityActions(
  set: UISliceSet,
  get: UISliceGet
): Pick<
  UISlice,
  'statusBarItems' | 'toggleStatusBarItem' | 'statusBarMenuOnlyUsage' | 'setStatusBarUsageDisplay'
> {
  function setStatusBarItem(item: StatusBarItem, enabled: boolean, menuOnly?: boolean): void {
    const { statusBarItems = DEFAULT_STATUS_BAR_ITEMS, statusBarMenuOnlyUsage } = get()
    const wasEnabled = statusBarItems.includes(item)
    const updates: Partial<Pick<UISlice, 'statusBarItems' | 'statusBarMenuOnlyUsage'>> = {}
    if (enabled !== wasEnabled) {
      updates.statusBarItems = enabled
        ? [...statusBarItems, item]
        : statusBarItems.filter((entry) => entry !== item)
    }
    if (
      menuOnly !== undefined &&
      isStatusBarUsageProvider(item) &&
      menuOnly !== statusBarMenuOnlyUsage.includes(item)
    ) {
      updates.statusBarMenuOnlyUsage = menuOnly
        ? [...statusBarMenuOnlyUsage, item]
        : statusBarMenuOnlyUsage.filter((provider) => provider !== item)
    }
    if (updates.statusBarItems === undefined && updates.statusBarMenuOnlyUsage === undefined) {
      return
    }
    set(updates)
    if (updates.statusBarItems !== undefined) {
      const persisted = window.api.ui
        .set({ statusBarItems: updates.statusBarItems })
        .catch(console.error)
      if (item === 'antigravity') {
        // Target the hosts focused at click time; the remote sync code loads on first toggle.
        const clicked = get()
        void import('./remote-antigravity-usage-toggle-sync')
          .then(({ scheduleRemoteAntigravityUsageToggleSync }) =>
            scheduleRemoteAntigravityUsageToggleSync(get, persisted, enabled, clicked)
          )
          .catch(console.error)
      }
    }
  }

  return {
    statusBarItems: [...DEFAULT_STATUS_BAR_ITEMS],
    toggleStatusBarItem: (item) => {
      const current = get().statusBarItems ?? DEFAULT_STATUS_BAR_ITEMS
      setStatusBarItem(item, !current.includes(item))
    },
    statusBarMenuOnlyUsage: [],
    setStatusBarUsageDisplay: (item, display) => {
      setStatusBarItem(item, display !== 'hidden', display === 'menu-only')
    }
  }
}
