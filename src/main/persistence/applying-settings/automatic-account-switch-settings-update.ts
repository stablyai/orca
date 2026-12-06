import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import {
  AUTOMATIC_ACCOUNT_SWITCH_PROVIDERS,
  dismissAutomaticAccountSwitchCuts
} from '../../../shared/settings/host-owned-settings'
import {
  normalizePausedAccounts,
  samePausedAccountIds,
  type PausedAccounts
} from '../../../shared/settings/paused-accounts'

export function applyAutomaticAccountSwitchSettingsUpdate(
  current: GlobalSettings,
  requested: Partial<GlobalSettings> & { experimentalAccountSwitching?: boolean },
  updates: Partial<GlobalSettings>
): void {
  delete updates.automaticAccountSwitchHistory
  if ('pausedAccounts' in updates) {
    const requestedPaused = updates.pausedAccounts
    if (requestedPaused && typeof requestedPaused === 'object') {
      const next: PausedAccounts = { ...current.pausedAccounts }
      let changed = false
      for (const provider of AUTOMATIC_ACCOUNT_SWITCH_PROVIDERS) {
        if (!(provider in requestedPaused)) {
          continue
        }
        const normalized = normalizePausedAccounts({ [provider]: requestedPaused[provider] })[
          provider
        ]
        if (!samePausedAccountIds(current.pausedAccounts?.[provider], normalized)) {
          if (normalized) {
            next[provider] = normalized
          } else {
            delete next[provider]
          }
          changed = true
        }
      }
      if (changed) {
        updates.pausedAccounts = next
      } else {
        delete updates.pausedAccounts
      }
    } else {
      delete updates.pausedAccounts
    }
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
      dismissAutomaticAccountSwitchCuts(current, AUTOMATIC_ACCOUNT_SWITCH_PROVIDERS)
    )
  }
}
