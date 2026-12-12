import {
  readBrowserMemorySaverPolicy,
  type BrowserMemorySaverGlobalSettings
} from '../../../shared/browser/guest-lifecycle/browser-memory-saver'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import { getBrowserPageIdleDiscard } from './browser-page-idle-discard'

export type BrowserMemorySaverSettingsSource = {
  getSettings: () => BrowserMemorySaverGlobalSettings | undefined
  onSettingsChanged?: (listener: (updates: Partial<GlobalSettings>) => void) => () => void
}

let stopMemorySaverSync: (() => void) | undefined
/** Applies Settings > Browser > Memory Saver now and on every change, without a restart. */
export function syncBrowserMemorySaverPolicy(store: BrowserMemorySaverSettingsSource): void {
  stopMemorySaverSync?.()
  const apply = (): void =>
    getBrowserPageIdleDiscard().configure(readBrowserMemorySaverPolicy(store.getSettings()))
  apply()
  stopMemorySaverSync = store.onSettingsChanged?.((updates) => {
    if ('browserGuestWorktreeRetentionBudget' in updates || 'browserMemorySaverHours' in updates) {
      apply()
    }
  })
}
