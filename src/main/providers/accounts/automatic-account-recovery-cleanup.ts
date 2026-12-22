import { decodeAccountCooldownKey } from '../../../shared/agent-accounts/account-cooldown-codec'
import type { AccountSwitchStatePatch } from './automatic-account-switch'
import {
  accountShowsRecovery,
  hasSystemDefaultCooldownEvidence,
  type RecoveryProvider
} from './automatic-account-recovery-rules'
import type { AutomaticAccountRecoveryDeps } from './automatic-account-recovery-types'
import { hostSelectionId } from './host-account-mutation-queue'
import { latestAccountReading } from './next-account-resolution'

export function clearSystemCooldownMarks(
  deps: AutomaticAccountRecoveryDeps,
  provider: RecoveryProvider,
  cutoff: number
): void {
  const settings = deps.settings()
  const patch: AccountSwitchStatePatch = {}
  const strip = (map: Readonly<Record<string, number>> | undefined) => {
    if (!map) {
      return undefined
    }
    const entries = Object.entries(map).filter(([key, until]) => {
      const decoded = decodeAccountCooldownKey(provider, key)
      if (decoded?.payer.kind !== 'system') {
        return true
      }
      return !(typeof until === 'number' && until <= cutoff)
    })
    return entries.length === Object.keys(map).length ? undefined : Object.fromEntries(entries)
  }
  const cooldowns = strip(settings.accountCooldowns?.[provider])
  if (cooldowns) {
    patch.accountCooldowns = { ...settings.accountCooldowns, [provider]: cooldowns }
  }
  const fallback = strip(settings.accountFallbackCooldowns?.[provider])
  if (fallback) {
    patch.accountFallbackCooldowns = {
      ...settings.accountFallbackCooldowns,
      [provider]: fallback
    }
  }
  if (patch.accountCooldowns || patch.accountFallbackCooldowns) {
    deps.saveState(patch)
  }
}

export function reconcileSystemCooldownMarks(
  deps: AutomaticAccountRecoveryDeps,
  provider: RecoveryProvider
): void {
  const settings = deps.settings()
  if (
    hostSelectionId(provider, settings) !== null ||
    !hasSystemDefaultCooldownEvidence(provider, settings)
  ) {
    return
  }
  const reading = latestAccountReading(deps.rateLimits()?.cachedAccountUsage(provider, true), null)
  const now = (deps.now ?? Date.now)()
  if (reading && accountShowsRecovery(provider, null, settings, reading, now)) {
    clearSystemCooldownMarks(deps, provider, now)
  }
}
