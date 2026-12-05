import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import {
  AUTOMATIC_ACCOUNT_SWITCH_PROVIDERS,
  automaticAccountSwitchHistoryWrites,
  cancelAutomaticAccountSwitchCuts
} from '../../../shared/settings/host-owned-settings'

export function applyAutomaticAccountSwitchSettingsUpdate(
  current: GlobalSettings,
  requested: Partial<GlobalSettings> & { experimentalAccountSwitching?: boolean },
  updates: Partial<GlobalSettings>
): void {
  if (!automaticAccountSwitchHistoryWrites.delete(requested)) {
    delete updates.automaticAccountSwitchHistory
  }
  const legacyOptOut = requested.experimentalAccountSwitching === false
  if (requested.automaticAccountSwitching === undefined && !legacyOptOut) {
    return
  }
  const enabled = !legacyOptOut && requested.automaticAccountSwitching === true
  updates.automaticAccountSwitching = enabled
  if (current.automaticAccountSwitching === true && !enabled) {
    Object.assign(
      updates,
      cancelAutomaticAccountSwitchCuts(current, AUTOMATIC_ACCOUNT_SWITCH_PROVIDERS)
    )
  }
}
