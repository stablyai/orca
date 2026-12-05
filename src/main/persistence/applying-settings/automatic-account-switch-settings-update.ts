import type { GlobalSettings } from '../../../shared/settings/global-settings-types'

export function applyAutomaticAccountSwitchSettingsUpdate(
  _current: GlobalSettings,
  requested: Partial<GlobalSettings> & { experimentalAccountSwitching?: boolean },
  updates: Partial<GlobalSettings>
): void {
  delete updates.automaticAccountSwitchHistory
  const legacyOptOut = requested.experimentalAccountSwitching === false
  if (requested.automaticAccountSwitching === undefined && !legacyOptOut) {
    return
  }
  updates.automaticAccountSwitching = !legacyOptOut && requested.automaticAccountSwitching === true
}
