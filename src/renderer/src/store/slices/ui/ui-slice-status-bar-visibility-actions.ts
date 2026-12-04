import { DEFAULT_STATUS_BAR_ITEMS } from '../../../../../shared/status-bar/status-bar-defaults'
import { isStatusBarUsageProvider } from '../../../../../shared/status-bar/status-bar-usage-display'
import type { StatusBarItem } from '../../../../../shared/ui-chrome/ui-chrome-types'
import { scheduleRemoteAntigravityUsageToggleSync } from './remote-antigravity-usage-toggle-sync'
import type { UISlice, UISliceGet, UISliceSet } from './ui-slice-contract'

export function createStatusBarVisibilityActions(
  set: UISliceSet,
  get: UISliceGet
): Pick<
  UISlice,
  'statusBarItems' | 'toggleStatusBarItem' | 'statusBarMenuOnlyUsage' | 'setStatusBarUsageDisplay'
> {
  function setStatusBarItem(item: StatusBarItem, enabled: boolean, menuOnly?: boolean): void {
    const { statusBarItems, statusBarMenuOnlyUsage } = get()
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
    // The acknowledged UI writer protects placement from stale snapshots.
    if (updates.statusBarItems !== undefined) {
      const persisted = window.api.ui
        .set({ statusBarItems: updates.statusBarItems })
        .catch(console.error)
      if (item === 'antigravity') {
        scheduleRemoteAntigravityUsageToggleSync(get, persisted, enabled)
      }
    }
  }

  return {
    statusBarItems: [...DEFAULT_STATUS_BAR_ITEMS],
    toggleStatusBarItem: (item) => {
      setStatusBarItem(item, !get().statusBarItems.includes(item))
    },
    statusBarMenuOnlyUsage: [],
    setStatusBarUsageDisplay: (item, display) => {
      setStatusBarItem(item, display !== 'hidden', display === 'menu-only')
    }
  }
}
