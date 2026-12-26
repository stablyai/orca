import type { PersistedUIState } from '../../../../../shared/orca-profiles/persisted-ui-state-types'
import type { StatusBarItem } from '../../../../../shared/ui-chrome/ui-chrome-types'
import {
  applyDefaultOnStatusBarItems,
  migrateStatusBarItems
} from '../../../../../shared/status-bar/status-bar-defaults'

export function hydrateStatusBarItems(
  ui: PersistedUIState,
  options?: { applyDefaults?: boolean }
): StatusBarItem[] {
  // Paired web hosts migrate their own defaults on load; backfilling here would inject items/flags older hosts reject.
  if (options?.applyDefaults === false) {
    return migrateStatusBarItems(ui.statusBarItems)
  }
  const applied = applyDefaultOnStatusBarItems(ui)
  // Main applies this on profile load too, since a headless serve never runs a renderer.
  if (typeof window !== 'undefined' && applied.needsSave) {
    window.api.ui.set({ statusBarItems: applied.items, ...applied.flags }).catch(console.error)
  }
  return applied.items
}
