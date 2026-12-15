import { automaticAccountSwitchReasonText } from '../../../providers/accounts/automatic-switch-reason'
import type { AgentSessionAccountHome } from '../../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { usageLimitResetsAt } from '../../../../shared/agent-session/failures/agent-session-usage-limit'
import type { AgentStatusIpcPayload } from '../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import type { AgentPhase } from '../../../../shared/agent-status/lifecycle/agent-transitions'
import { isAntigravityPredictionPermissionDeniedText } from '../../../acp/acp-dialects/antigravity-executor-error'
import { antigravityQuotaFailure } from '../../../acp/acp-dialects/antigravity-quota-notice'
import { agyQuotaGroup } from '../../../antigravity/agy-quota-group'
import {
  claudePooledUsageLimit,
  claudeStopFailureFact
} from '../../../claude/structured/journal/claude-usage-limits'
import { codexUsageLimitResetFromText } from '../../../codex/structured/catalog/codex-usage-limits'
import type { AgentPaneChange } from '../../../agent-hooks/observations/agent-transition-detector'
import type {
  AutomaticAccountSwitchResult,
  AutomaticSwitchAdapter,
  AutomaticSwitchProvider,
  AutomaticSwitchTerminalLimit
} from '../../../providers/accounts/automatic-switch-adapter'
import { hostCooldownAccountKey } from '../../../providers/accounts/next-account-resolution'
import type { AutomaticSwitchLimitReachedDeduper } from '../../../telemetry/automatic-account-switch-limit-telemetry'
import type { AutomaticPaneMover } from '../../session-lifecycle/projection/automatic-pane-move'

export type TerminalLimitSwitchOutcome =
  | { outcome: 'moved'; continued: boolean }
  | { outcome: 'unmoved'; reasonText?: string }
  | { outcome: 'superseded' }

export type TerminalUsageLimitDeps = {
  isSwitchingEnabled: () => boolean
  adapters: () => ReadonlyMap<AutomaticSwitchProvider, AutomaticSwitchAdapter>
  paneMover: () => AutomaticPaneMover
  hostLaunchHome: (provider: AutomaticSwitchProvider) => Promise<AgentSessionAccountHome | null>
  readHookRow: (paneKey: string) => AgentStatusIpcPayload | null
  phaseOf: (paneKey: string) => AgentPhase
  readCooldowns: (provider: AutomaticSwitchProvider) => Readonly<Record<string, number>> | undefined
  now: () => number
}

export const isTerminalAccountSpent = (
  adapter: AutomaticSwitchAdapter,
  accountId: string | null,
  cooldowns: Readonly<Record<string, number>> | undefined,
  now: number
): boolean =>
  adapter.terminal?.isAccountSpent
    ? adapter.terminal.isAccountSpent(accountId, cooldowns, now)
    : (adapter.provider === 'claude' || adapter.provider === 'codex') &&
      (cooldowns?.[hostCooldownAccountKey(adapter.provider, accountId)] ?? 0) > now

export function detectClaudeTerminalUsageLimit(
  row: AgentStatusIpcPayload,
  now: number
): AutomaticSwitchTerminalLimit | null {
  const failure = row.mainAgent?.failure
  const at = row.mainAgent?.stateStartedAt ?? now
  if (failure?.error !== 'rate_limit' || claudePooledUsageLimit(failure.message ?? '', at)) {
    return null
  }
  const fact = claudeStopFailureFact(failure, at)
  return fact?.kind === 'usageLimitReached'
    ? fact.usageLimit?.resetsAt !== undefined
      ? { resetsAt: fact.usageLimit.resetsAt }
      : {}
    : null
}

export function detectCodexTerminalUsageLimit(
  row: AgentStatusIpcPayload,
  now: number
): AutomaticSwitchTerminalLimit | null {
  const failure = row.mainAgent?.failure
  if (failure?.error !== 'usage_limit_exceeded') {
    return null
  }
  const resetsAt =
    usageLimitResetsAt(failure.resetsAt, now) ??
    codexUsageLimitResetFromText(failure.message ?? '', row.mainAgent?.stateStartedAt ?? now)
  return resetsAt !== undefined ? { resetsAt } : {}
}

export function detectAntigravityTerminalUsageLimit(
  row: AgentStatusIpcPayload,
  now: number
): AutomaticSwitchTerminalLimit | null {
  const msg = row.mainAgent?.outcome === 'failure' ? row.mainAgent.failure?.message : undefined
  if (!msg || row.turnEndDisposition === 'ambiguous') {
    return null
  }
  const quota = antigravityQuotaFailure(msg, row.mainAgent?.stateStartedAt ?? now)
  if (quota) {
    return {
      ...(quota.usageLimit?.resetsAt !== undefined && {
        resetsAt: quota.usageLimit.resetsAt
      }),
      group: agyQuotaGroup(row.model)
    }
  }
  return isAntigravityPredictionPermissionDeniedText(msg)
    ? { group: agyQuotaGroup(row.model), cause: 'prediction-denied' }
    : null
}

/** Pure limit classifier shared by terminal switch adapters and disabled/remote telemetry without constructing switch runtime. */
export function detectTerminalUsageLimit(
  row: AgentStatusIpcPayload,
  now: number
): { provider: AutomaticSwitchProvider; limit: AutomaticSwitchTerminalLimit } | null {
  if (!row.mainAgent?.failure) {
    return null
  }
  if (row.agentType === 'claude') {
    const limit = detectClaudeTerminalUsageLimit(row, now)
    return limit ? { provider: 'claude', limit } : null
  }
  if (row.agentType === 'codex') {
    const limit = detectCodexTerminalUsageLimit(row, now)
    return limit ? { provider: 'codex', limit } : null
  }
  if (row.agentType === 'antigravity') {
    const limit = detectAntigravityTerminalUsageLimit(row, now)
    return limit ? { provider: 'antigravity', limit } : null
  }
  return null
}

export function noteTerminalLimitReached(args: {
  deduper: AutomaticSwitchLimitReachedDeduper
  paneKey: string
  row: AgentStatusIpcPayload
  provider: AutomaticSwitchProvider
  startedAt: number
  isTurnEnd: boolean
  isRemote: boolean
  switchingEnabled: boolean
}): void {
  const turnEndedAt = args.row.mainAgent?.stateStartedAt ?? args.row.stateStartedAt
  if (args.isTurnEnd || turnEndedAt >= args.startedAt) {
    args.deduper.emitOnce(`terminal:${args.paneKey}:${turnEndedAt}`, {
      provider: args.provider,
      surface: 'terminal',
      runtime: args.isRemote ? 'remote' : 'local',
      automaticSwitchingEnabled: args.switchingEnabled
    })
  }
}

export function buildTerminalSwitchCut(args: {
  paneKey: string
  pane: {
    pty: { ptyId: string }
    session?: { transcriptPath?: string } | null
    cannotFollow?: boolean
  }
  row: AgentStatusIpcPayload
  terminal: { resumes: boolean }
  turnEndedAt: number
  limit: AutomaticSwitchTerminalLimit
  home: AgentSessionAccountHome
  account: string | null
}) {
  const { paneKey, pane, row, terminal, turnEndedAt, limit, home, account } = args
  const transcriptPath = pane.session?.transcriptPath
  return {
    id: `terminal:${paneKey}`,
    subject: {
      kind: 'terminal' as const,
      paneKey,
      ptyId: pane.pty.ptyId,
      ...(transcriptPath && { transcriptPath }),
      ...(row.model && { model: row.model }),
      resumes: terminal.resumes && !pane.cannotFollow
    },
    cut: {
      chain: 0,
      turnItemId: String(turnEndedAt),
      turnEndedAt,
      ...(limit.resetsAt !== undefined && { resetsAt: limit.resetsAt }),
      ...(limit.cause === 'prediction-denied' && { switchOnly: true as const })
    },
    home,
    ...(account !== null && { launchedAccountId: account })
  }
}

export function observeTerminalLimitGate(
  change: AgentPaneChange,
  isIdle: (phase: AgentPhase) => boolean
): { isTurnEnd: boolean; isRestored: boolean } {
  const isTurnEnd = change.kind === 'moved' && isIdle(change.to) && !isIdle(change.from)
  const isRestored = change.kind === 'seeded' && !change.fromTitle && isIdle(change.phase)
  return { isTurnEnd, isRestored }
}

export function noteLocalTerminalLimit(
  deduper: AutomaticSwitchLimitReachedDeduper,
  paneKey: string,
  row: AgentStatusIpcPayload | null,
  adapter: AutomaticSwitchAdapter | undefined,
  limit: AutomaticSwitchTerminalLimit | null,
  startedAt: number,
  isTurnEnd: boolean
): void {
  if (row && adapter && limit !== null && limit.cause !== 'prediction-denied') {
    noteTerminalLimitReached({
      deduper,
      paneKey,
      row,
      provider: adapter.provider,
      startedAt,
      isTurnEnd,
      isRemote: false,
      switchingEnabled: true
    })
  }
}

export function noteDisabledOrRemoteTerminalLimit(
  deduper: AutomaticSwitchLimitReachedDeduper,
  paneKey: string,
  row: AgentStatusIpcPayload | null,
  now: number,
  startedAt: number,
  isTurnEnd: boolean,
  isRemote: boolean,
  switchingEnabled: boolean
): void {
  const detected = row ? detectTerminalUsageLimit(row, now) : null
  if (row && detected && detected.limit.cause !== 'prediction-denied') {
    noteTerminalLimitReached({
      deduper,
      paneKey,
      row,
      provider: detected.provider,
      startedAt,
      isTurnEnd,
      isRemote,
      switchingEnabled
    })
  }
}
export async function runSerializedTerminalSwitch<T>(
  inFlightByProvider: Map<AutomaticSwitchProvider, Promise<T | undefined>>,
  provider: AutomaticSwitchProvider,
  hostAccount: () => string | null,
  account: string | null,
  canStart: () => boolean,
  start: () => Promise<T | undefined>
): Promise<{ result: T | undefined; aborted: boolean }> {
  // The account service records each waiting Antigravity pane's own switch history.
  if (provider === 'antigravity' && hostAccount() === account) {
    return canStart()
      ? { result: await start(), aborted: false }
      : { result: undefined, aborted: true }
  }
  let result: T | undefined
  for (
    let attempt = 0;
    attempt < 2 && result === undefined && hostAccount() === account;
    attempt++
  ) {
    const inFlight = inFlightByProvider.get(provider)
    if (inFlight) {
      result = await inFlight
      if (attempt === 0) {
        continue
      }
      break
    }
    if (!canStart()) {
      return { result: undefined, aborted: true }
    }
    const switchPromise = start()
    inFlightByProvider.set(provider, switchPromise)
    try {
      result = await switchPromise
    } finally {
      if (inFlightByProvider.get(provider) === switchPromise) {
        inFlightByProvider.delete(provider)
      }
    }
    break
  }
  return { result, aborted: false }
}
export function terminalSwitchReasonOutcome(
  result: AutomaticAccountSwitchResult | undefined,
  label: string,
  suppressReasonText = false
): TerminalLimitSwitchOutcome | undefined {
  if (!result || !('reasons' in result)) {
    return undefined
  }
  const reason = suppressReasonText ? undefined : result.reasons[0]?.reason
  const reasonText = reason && automaticAccountSwitchReasonText(reason, label)
  return reasonText ? { outcome: 'unmoved', reasonText } : { outcome: 'unmoved' }
}
