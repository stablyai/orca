import type { GlobalSettings } from '#shared/settings/global-settings-types'
import {
  AUTOMATIC_ACCOUNT_SWITCH_PROVIDERS,
  type AutomaticAccountSwitchProvider,
  dismissAutomaticAccountSwitchCuts
} from '#shared/settings/host-owned-settings'
import {
  pruneProviderCooldownMarks,
  sameAccountLogin
} from '../../providers/accounts/automatic-switch-source-recording'
import {
  normalizePausedAccounts,
  samePausedAccountIds,
  type PausedAccounts
} from '#shared/settings/paused-accounts'
import {
  SOFT_USAGE_CAP_PROVIDERS,
  normalizeProviderSoftUsageCaps,
  sameProviderSoftUsageCaps,
  type SoftUsageCaps
} from '#shared/settings/soft-usage-caps'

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
  applySoftUsageCapsUpdate(current, updates, hasRosterWrite)
  const legacyOptOut = requested.experimentalAccountSwitching === false
  if (requested.automaticAccountSwitching !== undefined || legacyOptOut) {
    updates.automaticAccountSwitching =
      !legacyOptOut && requested.automaticAccountSwitching === true
  }
  const disabled = applyProviderChoices(
    current,
    requested.automaticAccountSwitchingByProvider,
    updates
  )
  const all =
    current.automaticAccountSwitching === true && updates.automaticAccountSwitching === false
  if (all || disabled.length) {
    Object.assign(
      updates,
      dismissAutomaticAccountSwitchCuts(
        current,
        all ? AUTOMATIC_ACCOUNT_SWITCH_PROVIDERS : disabled
      )
    )
  }
}

function applyProviderChoices(
  current: GlobalSettings,
  patch: GlobalSettings['automaticAccountSwitchingByProvider'],
  updates: Partial<GlobalSettings>
): AutomaticAccountSwitchProvider[] {
  const disabled: AutomaticAccountSwitchProvider[] = []
  if ('automaticAccountSwitchingByProvider' in updates) {
    const next = { ...current.automaticAccountSwitchingByProvider }
    let changed = false
    for (const provider of AUTOMATIC_ACCOUNT_SWITCH_PROVIDERS) {
      const enabled = patch?.[provider]
      if (typeof enabled !== 'boolean' || enabled === (next[provider] !== false)) {
        continue
      }
      if (enabled) {
        delete next[provider]
      } else {
        next[provider] = false
        disabled.push(provider)
      }
      changed = true
    }
    if (changed) {
      updates.automaticAccountSwitchingByProvider = next
    } else {
      delete updates.automaticAccountSwitchingByProvider
    }
  }
  return disabled
}

function applySoftUsageCapsUpdate(
  current: GlobalSettings,
  updates: Partial<GlobalSettings>,
  hasRosterWrite: boolean
): void {
  const hasCapsWrite = 'softUsageCaps' in updates
  if (!hasCapsWrite && !hasRosterWrite) {
    return
  }
  const requestedCaps =
    hasCapsWrite && updates.softUsageCaps && typeof updates.softUsageCaps === 'object'
      ? updates.softUsageCaps
      : undefined
  const next: SoftUsageCaps = { ...current.softUsageCaps }
  let changed = false
  for (const provider of SOFT_USAGE_CAP_PROVIDERS) {
    let caps = next[provider]
    let touched = false
    if (requestedCaps && provider in requestedCaps) {
      caps = normalizeProviderSoftUsageCaps(requestedCaps[provider])
      touched = true
    }
    if (provider === 'claude' || provider === 'codex') {
      const nextAccounts = updates[MANAGED_ROSTER_KEYS[provider]]
      if (nextAccounts && caps) {
        const liveIds = new Set(nextAccounts.map((account) => account.id))
        const filtered = normalizeProviderSoftUsageCaps(caps, liveIds)
        if (!sameProviderSoftUsageCaps(caps, filtered)) {
          caps = filtered
          touched = true
        }
      }
    }
    if (touched && !sameProviderSoftUsageCaps(current.softUsageCaps?.[provider], caps)) {
      if (caps) {
        next[provider] = caps
      } else {
        delete next[provider]
      }
      changed = true
    }
  }
  if (changed) {
    updates.softUsageCaps = next
  } else if (hasCapsWrite) {
    delete updates.softUsageCaps
  }
}
