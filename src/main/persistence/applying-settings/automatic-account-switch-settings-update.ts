import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import {
  AutomaticAccountSwitchingSchema,
  automaticAccountSwitchHistoryWrites
} from '../../../shared/settings/host-owned-settings'

export function applyAutomaticAccountSwitchSettingsUpdate(
  current: GlobalSettings,
  requested: Partial<GlobalSettings>,
  updates: Partial<GlobalSettings>
): void {
  if (!automaticAccountSwitchHistoryWrites.delete(requested)) {
    delete updates.automaticAccountSwitchHistory
  }
  if (requested.automaticAccountSwitching === undefined) {
    return
  }
  if (
    current.experimentalAccountSwitching !== true ||
    updates.experimentalAccountSwitching === false
  ) {
    throw new Error('Account switching experiment is disabled')
  }
  const acceptance = AutomaticAccountSwitchingSchema.parse(requested.automaticAccountSwitching)
  updates.automaticAccountSwitching = acceptance ? { acceptedAt: Date.now() } : undefined
}
