import { readPausedAccountIds } from '../../../../shared/settings/paused-accounts'
import { subscriptionSpentUntil } from '../../../../shared/agent-accounts/next-account-in-order'
import { getObservedAccountUsage } from '../../../../shared/agent-usage/rate-limits/account-usage-observations'
import { overageCarriesTurns } from '../../../../shared/agent-usage/rate-limits/rate-limit-spent-windows'
import { usageSignedOutAt } from '../../../../shared/agent-usage/rate-limits/usage-sign-out'
import type { AccountUsageUpdate } from '../../../../shared/agent-usage/rate-limits/rate-limit-usage-updates'
import type { AutomaticSwitchAdapter } from '../../../providers/accounts/automatic-switch-adapter'
import type { RateLimitService } from '../../../rate-limits/service/rate-limit-service'
import { STALE_THRESHOLD_MS } from '../../../rate-limits/service/service-types'
import { isAgentPaneIdlePhase } from '../../session-lifecycle/projection/automatic-pane-move'
import { isTerminalAccountSpent, type TerminalUsageLimitDeps } from './terminal-usage-limit-detect'
import { usageRejectsLogin } from '../../../providers/accounts/next-account-resolution'

export type ClaudeUsageObservations = ReturnType<RateLimitService['cachedAccountUsage']>

export function isFreshExhaustedClaudeReading(
  observations: ClaudeUsageObservations | undefined,
  accountId: string | null,
  now: number
): boolean {
  if (!observations) {
    return false
  }
  const reading = getObservedAccountUsage(observations, {
    accountId,
    runtime: 'host',
    wslDistro: null
  })
  if (
    !reading ||
    reading.status !== 'ok' ||
    !Number.isFinite(reading.updatedAt) ||
    now - reading.updatedAt > STALE_THRESHOLD_MS ||
    overageCarriesTurns(reading.extraUsage)
  ) {
    return false
  }
  return subscriptionSpentUntil(reading, undefined, now) !== undefined
}

export function canSelectedClaudeAccountTakeWork(
  adapter: AutomaticSwitchAdapter,
  observations: ClaudeUsageObservations | undefined,
  account: { lastAuthenticatedAt: number; signedOutAt?: number } | undefined,
  target: string | null,
  cooldowns: Readonly<Record<string, number>> | undefined,
  pausedIds: ReadonlySet<string> | undefined,
  now: number
): boolean {
  if (target !== null && pausedIds?.has(target)) {
    return false
  }
  // The same persisted sign-out rule as managedBackup: a reading may be gone
  // after selecting the account, so the saved state decides.
  if (account !== undefined && (account.signedOutAt ?? -Infinity) >= account.lastAuthenticatedAt) {
    return false
  }
  if (
    adapter.targetHold?.(target, undefined, now) !== undefined ||
    isTerminalAccountSpent(adapter, target, cooldowns, now)
  ) {
    return false
  }
  if (observations) {
    const reading = getObservedAccountUsage(observations, {
      accountId: target,
      runtime: 'host',
      wslDistro: null
    })
    if (
      reading &&
      (account === undefined
        ? usageSignedOutAt(reading) !== undefined
        : usageRejectsLogin(reading, account, now))
    ) {
      return false
    }
  }
  return true
}

export function hasClaudeUsageUpdate(updates: readonly AccountUsageUpdate[]): boolean {
  return updates.some((update) => update.provider === 'claude')
}

export async function reconsiderIdleClaudePanesFromUsage(
  deps: TerminalUsageLimitDeps,
  isProviderSwitchInFlight: () => boolean
): Promise<void> {
  if (!deps.isSwitchingEnabled('claude') || isProviderSwitchInFlight()) {
    return
  }
  const adapter = deps.adapters().get('claude')
  const terminal = adapter?.terminal
  const observations = deps.readClaudeUsage?.()
  if (!adapter || !terminal || !observations) {
    return
  }
  const target = terminal.hostAccount()
  const now = deps.now()
  if (
    !canSelectedClaudeAccountTakeWork(
      adapter,
      observations,
      deps.readClaudeAccount?.(target),
      target,
      deps.readCooldowns('claude', now),
      deps.readPausedAccountIds?.('claude') ??
        (deps.readSettings?.() ? readPausedAccountIds(deps.readSettings()!, 'claude') : undefined),
      now
    )
  ) {
    return
  }
  const mover = deps.paneMover()
  const panes = await terminal.panes()
  for (const pane of panes) {
    if (
      !deps.isSwitchingEnabled('claude') ||
      isProviderSwitchInFlight() ||
      terminal.hostAccount() !== target
    ) {
      return
    }
    if (pane.cannotFollow || !isAgentPaneIdlePhase(deps.phaseOf(pane.paneKey))) {
      continue
    }
    const account = terminal.paneAccount(pane)
    if (account === undefined || account === target) {
      continue
    }
    const checkNow = deps.now()
    const currentObservations = deps.readClaudeUsage?.()
    if (
      !isFreshExhaustedClaudeReading(currentObservations, account, checkNow) ||
      !canSelectedClaudeAccountTakeWork(
        adapter,
        currentObservations,
        deps.readClaudeAccount?.(target),
        target,
        deps.readCooldowns('claude', checkNow),
        deps.readPausedAccountIds?.('claude') ??
          (deps.readSettings?.()
            ? readPausedAccountIds(deps.readSettings()!, 'claude')
            : undefined),
        checkNow
      )
    ) {
      continue
    }
    await mover.movePane('claude', terminal, pane, {
      target,
      continueAfterMove: false,
      isCurrent: () => {
        const recheckNow = deps.now()
        const latestObservations = deps.readClaudeUsage?.()
        return (
          deps.isSwitchingEnabled('claude') &&
          !isProviderSwitchInFlight() &&
          terminal.hostAccount() === target &&
          terminal.paneAccount(pane) === account &&
          isFreshExhaustedClaudeReading(latestObservations, account, recheckNow) &&
          canSelectedClaudeAccountTakeWork(
            adapter,
            latestObservations,
            deps.readClaudeAccount?.(target),
            target,
            deps.readCooldowns('claude', recheckNow),
            deps.readPausedAccountIds?.('claude') ??
              (deps.readSettings?.()
                ? readPausedAccountIds(deps.readSettings()!, 'claude')
                : undefined),
            recheckNow
          )
        )
      }
    })
  }
}
