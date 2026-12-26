import { isTerminalAccountSpent, type TerminalUsageLimitDeps } from './terminal-usage-limit-detect'
import { agyRefusalPatch } from '../../../antigravity/accounts/agy-quota-group'
import type { AccountCooldowns } from '../../../../shared/settings/host-owned-settings'
import * as codec from '../../../../shared/agent-accounts/account-cooldown-codec'
import {
  applyManagedCooldownUpdates,
  DEFAULT_ACCOUNT_COOLDOWN_MS
} from '../../../../shared/settings/account-fallback-cooldowns'
import type {
  AutomaticSwitchAdapter,
  AutomaticSwitchTerminalAdapter,
  AutomaticSwitchTerminalLimit
} from '../../../providers/accounts/automatic-switch-adapter'
type CooldownPatch = {
  accountCooldowns?: AccountCooldowns
  accountFallbackCooldowns?: AccountCooldowns
  accountCooldownRefusedAt?: AccountCooldowns
}
export type CooldownStore<T = unknown> = {
  getSettings(): T & CooldownPatch
  updateSettings?(patch: CooldownPatch): void
}

export function offHostLimitRecorder(
  storeForHost: () => CooldownStore | undefined,
  provider: 'claude' | 'codex' | 'antigravity',
  hasRecoveredAfter?: (key: string, since: number, now: number) => boolean
): NonNullable<AutomaticSwitchTerminalAdapter['noteOffHostLimit']> {
  return (accountId, resetAt, now, group, limit, turnEndedAt) => {
    const store = storeForHost()
    const payer = store?.updateSettings ? codec.hostCooldownPayer(provider, accountId) : undefined
    if (!store?.updateSettings || !payer) {
      return
    }
    const cut = { ...(limit ?? { resetsAt: resetAt }), turnEndedAt: turnEndedAt ?? now }
    const agy = provider === 'antigravity'
    const fb = agy ? `a.${group === 'gemini' || group === '3p' ? group : 'all'}` : 'all'
    const raw = codec.cooldownUpdatesFromCut(provider, payer, cut, now, fb)
    const [ex, gu] = agy ? [{ ...raw.guessed, ...raw.explicit }, {}] : [raw.explicit, raw.guessed]
    if (!agy && hasRecoveredAfter) {
      for (const [k, u] of Object.entries(gu)) {
        if (hasRecoveredAfter(k, u - DEFAULT_ACCOUNT_COOLDOWN_MS, now)) {
          delete gu[k]
        }
      }
    }
    const settings = store.getSettings()
    const patch = applyManagedCooldownUpdates(settings, provider, ex, gu, now)
    if (!agy) {
      return patch ? store.updateSettings(patch) : undefined
    }
    const refusals = Object.fromEntries(Object.keys(ex).map((key) => [key, cut.turnEndedAt]))
    const agyPatch = {
      ...(patch && { accountCooldowns: patch.accountCooldowns }),
      ...agyRefusalPatch(settings, refusals)
    }
    if (Object.keys(agyPatch).length > 0) {
      store.updateSettings(agyPatch)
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
  adapter.terminal?.noteOffHostLimit?.(account, reset, now, limit.group, limit, ended)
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
    isTerminalAccountSpent(
      adapter,
      account,
      deps.readCooldowns(adapter.provider, now),
      now,
      limit.group
    )
  )
}
