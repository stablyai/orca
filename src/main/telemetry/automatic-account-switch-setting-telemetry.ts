import { AUTOMATIC_ACCOUNT_SWITCH_PROVIDERS } from '#shared/agent-accounts/automatic-switch-providers'
import type { AutomaticSwitchPreferences } from '#shared/settings/automatic-account-switching'
import type { AutomaticAccountSwitchingSettingSource } from '#shared/telemetry/schemas/telemetry-automatic-account-switch-event-schemas'
import { track } from './client'

function trackAutomaticAccountSwitchingSettingChanged(
  enabled: boolean,
  source: AutomaticAccountSwitchingSettingSource
): void {
  try {
    track('automatic_account_switching_setting_changed', { enabled, source })
  } catch {
    // Telemetry never breaks settings persistence.
  }
}

export function trackAutomaticAccountSwitchingSettingUpdate(
  before: AutomaticSwitchPreferences,
  after: AutomaticSwitchPreferences,
  updates: {
    automaticAccountSwitchingByProvider?: AutomaticSwitchPreferences['automaticAccountSwitchingByProvider']
    automaticAccountSwitching?: boolean | null
    experimentalAccountSwitching?: boolean
  },
  source: AutomaticAccountSwitchingSettingSource = 'settings'
): void {
  if (updates.automaticAccountSwitchingByProvider) {
    for (const provider of AUTOMATIC_ACCOUNT_SWITCH_PROVIDERS) {
      const enabled = after.automaticAccountSwitchingByProvider?.[provider] !== false
      if (
        updates.automaticAccountSwitchingByProvider[provider] !== undefined &&
        enabled !== (before.automaticAccountSwitchingByProvider?.[provider] !== false)
      ) {
        try {
          track('automatic_account_switch_provider_changed', { provider, enabled })
        } catch {
          // Telemetry never breaks settings persistence.
        }
      }
    }
  }
  const touched =
    updates.automaticAccountSwitching !== undefined ||
    updates.experimentalAccountSwitching === false
  if (
    touched &&
    (before.automaticAccountSwitching === true) !== (after.automaticAccountSwitching === true)
  ) {
    trackAutomaticAccountSwitchingSettingChanged(after.automaticAccountSwitching === true, source)
  }
}
