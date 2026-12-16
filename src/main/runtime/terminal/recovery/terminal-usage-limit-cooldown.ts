import { isTerminalAccountSpent, type TerminalUsageLimitDeps } from './terminal-usage-limit-detect'
import type { AccountCooldowns } from '../../../../shared/settings/host-owned-settings'
import {
  applyManagedCooldownUpdates,
  DEFAULT_ACCOUNT_COOLDOWN_MS
} from '../../../../shared/settings/account-fallback-cooldowns'
import { agyCooldownKey } from '../../../antigravity/agy-quota-group'
import { hostCooldownAccountKey } from '../../../providers/accounts/next-account-resolution'
import type {
  AutomaticSwitchAdapter,
  AutomaticSwitchTerminalAdapter,
  AutomaticSwitchTerminalLimit
} from '../../../providers/accounts/automatic-switch-adapter'
export type CooldownStore<T = unknown> = {
  getSettings(): T & {
    accountCooldowns?: AccountCooldowns
    accountFallbackCooldowns?: AccountCooldowns
  }
  updateSettings?(patch: {
    accountCooldowns?: AccountCooldowns
    accountFallbackCooldowns?: AccountCooldowns
  }): void
}

export function offHostLimitRecorder(
  storeForHost: () => CooldownStore | undefined,
  provider: 'claude' | 'codex' | 'antigravity',
  hasRecoveredAfter?: (key: string, since: number) => boolean
): NonNullable<AutomaticSwitchTerminalAdapter['noteOffHostLimit']> {
  return (accountId, resetAt, now, group, guessed = false) => {
    const store = storeForHost()
    if (!store?.updateSettings) {
      return
    }
    const settings = store.getSettings()
    const key =
      provider === 'antigravity'
        ? accountId &&
          agyCooldownKey(accountId, group === 'gemini' || group === '3p' ? group : 'all')
        : hostCooldownAccountKey(provider, accountId)
    if (!key) {
      return
    }
    const isGuess = provider !== 'antigravity' && guessed
    // Mirror the structured recorder: a guessed hold must not reinstall a
    // cooldown on an account that already recovered since this limit
    // (successful-turn or qualifying-reading evidence, supplied by the
    // predicate). Explicit provider resets are never dropped.
    if (isGuess && hasRecoveredAfter?.(key, resetAt - DEFAULT_ACCOUNT_COOLDOWN_MS)) {
      return
    }
    const patch = applyManagedCooldownUpdates(
      settings,
      provider,
      isGuess ? {} : { [key]: resetAt },
      isGuess ? { [key]: resetAt } : {},
      now
    )
    if (patch) {
      store.updateSettings(
        provider === 'antigravity' ? { accountCooldowns: patch.accountCooldowns } : patch
      )
    }
  }
}

export function isFreshTerminalLimit(
  adapter: AutomaticSwitchAdapter,
  ended: number,
  reset: number,
  now: number,
  predictionDenied = false
): boolean {
  const after = adapter.after()
  return (
    Number.isFinite(after) && ended > after && ended <= now && (predictionDenied || reset > now)
  )
}

export function noteFreshOffHostLimit(
  adapter: AutomaticSwitchAdapter,
  account: string | null,
  limit: AutomaticSwitchTerminalLimit,
  ended: number,
  reset: number,
  now: number
) {
  if (limit.cause === 'prediction-denied' || !isFreshTerminalLimit(adapter, ended, reset, now)) {
    return false
  }
  adapter.terminal?.noteOffHostLimit?.(
    account,
    reset,
    now,
    limit.group,
    limit.resetsAt === undefined
  )
  return true
}

export const canActOnTerminalLimit = (
  adapter: AutomaticSwitchAdapter,
  account: string | null,
  limit: AutomaticSwitchTerminalLimit,
  ended: number,
  reset: number,
  now: number,
  deps: Pick<TerminalUsageLimitDeps, 'readCooldowns'>
): boolean => {
  const fresh = isFreshTerminalLimit(adapter, ended, reset, now, true)
  if (!fresh || limit.cause === 'prediction-denied' || reset > now) {
    return fresh
  }
  return (
    adapter.provider !== 'antigravity' &&
    isTerminalAccountSpent(adapter, account, deps.readCooldowns(adapter.provider), now, limit.group)
  )
}
