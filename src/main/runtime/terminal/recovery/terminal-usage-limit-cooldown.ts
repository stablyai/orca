import { isTerminalAccountSpent, type TerminalUsageLimitDeps } from './terminal-usage-limit-detect'
import {
  nextAutomaticAccountSwitchState,
  type AccountCooldowns
} from '../../../../shared/settings/host-owned-settings'
import {
  cooldownEntriesFromCut,
  hostCooldownPayer
} from '../../../../shared/agent-accounts/account-cooldown-codec'
import { agyCooldownKey } from '../../../antigravity/agy-quota-group'
import type {
  AutomaticSwitchAdapter,
  AutomaticSwitchTerminalAdapter,
  AutomaticSwitchTerminalLimit
} from '../../../providers/accounts/automatic-switch-adapter'
export type CooldownStore<T = unknown> = {
  getSettings(): T & { accountCooldowns?: AccountCooldowns }
  updateSettings?(patch: { accountCooldowns?: AccountCooldowns }): void
}

export function offHostLimitRecorder(
  storeForHost: () => CooldownStore | undefined,
  provider: 'claude' | 'codex' | 'antigravity'
): NonNullable<AutomaticSwitchTerminalAdapter['noteOffHostLimit']> {
  return (accountId, resetAt, now, group, limit, turnEndedAt) => {
    const store = storeForHost()
    if (!store?.updateSettings) {
      return
    }
    const settings = store.getSettings()
    const existing = settings.accountCooldowns?.[provider]
    const cut = { ...limit, resetsAt: limit?.resetsAt ?? resetAt, turnEndedAt: turnEndedAt ?? now }
    const payer = provider === 'antigravity' ? undefined : hostCooldownPayer(provider, accountId)
    const agyG = group === 'gemini' || group === '3p' ? group : 'all'
    const agyK =
      provider === 'antigravity' && accountId ? agyCooldownKey(accountId, agyG) : undefined
    const updates = agyK
      ? Number.isFinite(resetAt) && resetAt > now
        ? { [agyK]: resetAt }
        : {}
      : payer
        ? cooldownEntriesFromCut(provider, payer, cut, now)
        : {}
    const fresh = Object.fromEntries(
      Object.entries(updates).filter(([k, u]) => u > Math.max(now, existing?.[k] ?? 0))
    )
    if (!Object.keys(fresh).length) {
      return
    }
    const { accountCooldowns } = nextAutomaticAccountSwitchState(
      settings,
      provider,
      undefined,
      0,
      [],
      now,
      fresh
    )
    store.updateSettings({ accountCooldowns })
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
    isTerminalAccountSpent(adapter, account, deps.readCooldowns(adapter.provider), now, limit.group)
  )
}
