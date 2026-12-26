import type { UISlice } from './ui-slice-contract'
import { DEFAULT_STATUS_BAR_ITEMS } from '../../../../../shared/status-bar/status-bar-defaults'
import { createLazyActionGroup } from '../worktrees/lazy-core-slice-actions'
import type { AppStoreGet, AppStoreSet } from '../../types'

export function createStatusBarPreferenceActions(
  set: AppStoreSet,
  get: AppStoreGet
): Partial<UISlice> {
  // Toggles made while the remote sync code loads keep click order, so the last one wins.
  const syncRemoteAntigravityToggle = createLazyActionGroup(
    () => import('./remote-antigravity-usage-toggle-sync'),
    'remote-antigravity-usage-toggle-sync'
  )(
    (sync) => sync.scheduleRemoteAntigravityUsageToggleSync,
    (error) => console.error('Failed to sync the Antigravity usage toggle:', error)
  )
  return {
    statusBarItems: [...DEFAULT_STATUS_BAR_ITEMS],
    hiddenPluginUsageProviders: [],
    togglePluginUsageProvider: (provider) => {
      const hidden = get().hiddenPluginUsageProviders
      const hiddenPluginUsageProviders = hidden.includes(provider)
        ? hidden.filter((id) => id !== provider)
        : [...hidden, provider]
      set({ hiddenPluginUsageProviders })
      window.api.ui.set({ hiddenPluginUsageProviders }).catch(console.error)
    },
    toggleStatusBarItem: (item) => {
      const current = get().statusBarItems || DEFAULT_STATUS_BAR_ITEMS
      const enabled = !current.includes(item)
      const updated = enabled ? [...current, item] : current.filter((i) => i !== item)
      set({ statusBarItems: updated })
      const persisted = window.api.ui.set({ statusBarItems: updated }).catch(console.error)
      if (item === 'antigravity') {
        // Pass the state at click time, which names the focused host.
        void syncRemoteAntigravityToggle(get, persisted, enabled, get()).catch(console.error)
      }
    }
  }
}
