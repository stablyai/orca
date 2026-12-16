import type { OrderedAccountProvider } from '../../../shared/agent-accounts/provider-account-order'
import { nextAutomaticAccountSwitchState } from '../../../shared/settings/host-owned-settings'
import { nextFallbackCooldownMarks } from '../../../shared/settings/account-fallback-cooldowns'
import type { AccountSwitchStatePatch } from './automatic-account-switch'
import {
  restoreAutomaticSwitchStatePatch,
  type AccountSwitchSettings
} from './automatic-switch-reason'

type RecordedSwitchState = AccountSwitchStatePatch &
  Required<Pick<AccountSwitchStatePatch, 'accountFallbackCooldowns'>>

/** A managed switch's state write, with the guess mark when its cooldown was guessed. */
export function recordManagedSwitchState(
  before: AccountSwitchSettings,
  provider: OrderedAccountProvider,
  sourceKey: string | undefined,
  resetAt: number,
  handledIds: readonly string[],
  at: number,
  guessed: boolean
): RecordedSwitchState {
  const rec = nextAutomaticAccountSwitchState(before, provider, sourceKey, resetAt, handledIds, at)
  return {
    ...rec,
    accountFallbackCooldowns: nextFallbackCooldownMarks(
      before,
      provider,
      rec.accountCooldowns?.[provider],
      sourceKey,
      guessed ? resetAt : undefined
    )
  }
}

/** Undoes `recorded` unless a newer write replaced it; the guess marks go back with the cooldowns
 *  they belong to, so a restored guess can still end early. */
export function restoreManagedSwitchStatePatch(
  latest: AccountSwitchSettings,
  before: AccountSwitchSettings,
  recorded: RecordedSwitchState,
  provider: OrderedAccountProvider
): AccountSwitchStatePatch | null {
  const patch = restoreAutomaticSwitchStatePatch(latest, before, recorded, provider)
  if (
    !patch ||
    latest.accountFallbackCooldowns?.[provider] !== recorded.accountFallbackCooldowns[provider]
  ) {
    return patch
  }
  return {
    ...patch,
    accountFallbackCooldowns: {
      ...latest.accountFallbackCooldowns,
      [provider]: before.accountFallbackCooldowns?.[provider] ?? {}
    }
  }
}
