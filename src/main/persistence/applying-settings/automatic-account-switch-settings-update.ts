import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import {
  AUTOMATIC_ACCOUNT_SWITCH_PROVIDERS,
  dismissAutomaticAccountSwitchCuts,
  readHostOwnedSetting
} from '../../../shared/settings/host-owned-settings'
import {
  pruneProviderCooldownMarks,
  sameAccountLogin
} from '../../providers/accounts/automatic-switch-source-recording'
import {
  normalizePausedAccounts,
  samePausedAccountIds,
  type PausedAccounts
} from '../../../shared/settings/paused-accounts'

const MANAGED_ROSTER_KEYS = {
  claude: 'claudeManagedAccounts',
  codex: 'codexManagedAccounts'
} as const

export function applyAutomaticAccountSwitchSettingsUpdate(
  current: GlobalSettings,
  requested: Partial<GlobalSettings> & { experimentalAccountSwitching?: boolean },
  updates: Partial<GlobalSettings>
): void {
  delete updates.automaticAccountSwitchHistory
  for (const key of ['automaticAccountFiveHourPercent', 'automaticAccountWeeklyPercent'] as const) {
    if (key in updates && readHostOwnedSetting(updates, key) === undefined) {
      delete updates[key]
    }
  }
  const hasPausedWrite = 'pausedAccounts' in updates
  const hasRosterWrite =
    updates.claudeManagedAccounts !== undefined || updates.codexManagedAccounts !== undefined
  if (hasPausedWrite || hasRosterWrite) {
    const requestedPaused =
      hasPausedWrite && updates.pausedAccounts && typeof updates.pausedAccounts === 'object'
        ? updates.pausedAccounts
        : undefined
    const next: PausedAccounts = { ...current.pausedAccounts }
    let changed = false
    for (const provider of AUTOMATIC_ACCOUNT_SWITCH_PROVIDERS) {
      let ids: string[] | undefined = next[provider]
      let touched = false
      if (requestedPaused && provider in requestedPaused) {
        ids = normalizePausedAccounts({ [provider]: requestedPaused[provider] })[provider]
        touched = true
      }
      if (provider === 'claude' || provider === 'codex') {
        const nextAccounts = updates[MANAGED_ROSTER_KEYS[provider]]
        if (nextAccounts) {
          const liveById = new Map(nextAccounts.map((a) => [a.id, a] as const))
          const prev = current[MANAGED_ROSTER_KEYS[provider]] ?? []
          const removedIds = new Set(
            prev.filter((a) => !sameAccountLogin(a, liveById.get(a.id))).map((a) => a.id)
          )
          const prunedCooldowns = pruneProviderCooldownMarks(
            (updates.accountCooldowns ?? current.accountCooldowns)?.[provider],
            provider,
            removedIds
          )
          if (prunedCooldowns) {
            updates.accountCooldowns = {
              ...(updates.accountCooldowns ?? current.accountCooldowns),
              [provider]: prunedCooldowns
            }
          }
          const prunedFallbacks = pruneProviderCooldownMarks(
            (updates.accountFallbackCooldowns ?? current.accountFallbackCooldowns)?.[provider],
            provider,
            removedIds
          )
          if (prunedFallbacks) {
            updates.accountFallbackCooldowns = {
              ...(updates.accountFallbackCooldowns ?? current.accountFallbackCooldowns),
              [provider]: prunedFallbacks
            }
          }
          if (ids?.length) {
            const filtered = ids.filter((id) => liveById.has(id))
            if (filtered.length !== ids.length) {
              ids = filtered.length > 0 ? filtered : undefined
              touched = true
            }
          }
        }
      }
      if (touched && !samePausedAccountIds(current.pausedAccounts?.[provider], ids)) {
        if (ids) {
          next[provider] = ids
        } else {
          delete next[provider]
        }
        changed = true
      }
    }
    if (changed) {
      updates.pausedAccounts = next
    } else if (hasPausedWrite) {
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
