import type { GlobalSettings } from '../../../shared/settings/global-settings-types'

/** Turning the default back on stamps when, so no bot catches up a slot from while it was off. */
export function applyLookAroundDefaultUpdate(
  current: GlobalSettings,
  updates: Partial<GlobalSettings>
): void {
  delete updates.botLookAroundDefaultSince
  if (!('botLookAroundDefault' in updates)) {
    return
  }
  updates.botLookAroundDefault = updates.botLookAroundDefault !== false
  if (updates.botLookAroundDefault && current.botLookAroundDefault === false) {
    updates.botLookAroundDefaultSince = Date.now()
  }
}
