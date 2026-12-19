import type { readPausedAccountIds } from '../../../../shared/settings/paused-accounts'
import { automaticAccountSwitchReasonText } from '../../../providers/accounts/automatic-switch-reason'
import type { AgentSessionAccountHome } from '../../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import {
  usageLimitFromBlockers,
  usageLimitResetsAt
} from '../../../../shared/agent-session/failures/agent-session-usage-limit'
import type { AgentStatusIpcPayload } from '../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import type { AgentPhase } from '../../../../shared/agent-status/lifecycle/agent-transitions'
import { isAntigravityPredictionPermissionDeniedText } from '../../../acp/acp-dialects/antigravity-executor-error'
import { antigravityQuotaFailure } from '../../../acp/acp-dialects/antigravity-quota-notice'
import { agyQuotaGroup } from '../../../antigravity/agy-quota-group'
import { claudeStopFailureFact } from '../../../claude/structured/journal/claude-usage-limits'
import { codexUsageLimitResetFromText } from '../../../codex/structured/catalog/codex-usage-limits'
import type { AgentPaneChange } from '../../../agent-hooks/observations/agent-transition-detector'
import type {
  AutomaticAccountSwitchResult,
  AutomaticSwitchAdapter,
  AutomaticSwitchProvider,
  AutomaticSwitchTerminalLimit,
  AutomaticSwitchTerminalPane
} from '../../../providers/accounts/automatic-switch-adapter'
import { isHostAccountCoolingDown } from '../../../../shared/agent-accounts/next-account-in-order'
import type { AutomaticSwitchLimitReachedDeduper } from '../../../telemetry/automatic-account-switch-limit-telemetry'
import type { RateLimitService } from '../../../rate-limits/service/rate-limit-service'
import type { AutomaticPaneMover } from '../../session-lifecycle/projection/automatic-pane-move'
import type { Auth } from './terminal-limit-eligibility'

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
  readSettings?: () => Parameters<typeof readPausedAccountIds>[0] | undefined
  readClaudeUsage?: () => ReturnType<RateLimitService['cachedAccountUsage']> | undefined
  readClaudeAccount?: (id: string | null) => Auth | undefined
  readPausedAccountIds?: (provider: AutomaticSwitchProvider) => ReadonlySet<string> | undefined
  attemptTimeoutMs?: number
  now: () => number
}

export const isTerminalAccountSpent = (
  adapter: AutomaticSwitchAdapter,
  accountId: string | null,
  cooldowns: Readonly<Record<string, number>> | undefined,
  now: number,
  group?: string
): boolean =>
  adapter.terminal?.isAccountSpent
    ? adapter.terminal.isAccountSpent(accountId, cooldowns, now, group)
    : (adapter.provider === 'claude' || adapter.provider === 'codex') &&
      isHostAccountCoolingDown(adapter.provider, accountId, cooldowns, now, group)

export function detectClaudeTerminalUsageLimit(
  row: AgentStatusIpcPayload,
  now: number
): AutomaticSwitchTerminalLimit | null {
  const f = row.mainAgent?.failure
  if (/session or weekly (?:usage )?limit/i.test(f?.message ?? '')) {
    return null
  }
  const fact = claudeStopFailureFact(f, row.mainAgent?.stateStartedAt ?? now)
  const lim = fact?.kind === 'usageLimitReached' ? (fact.usageLimit ?? {}) : null
  return lim && row.model ? { ...lim, group: row.model } : lim
}

export function detectCodexTerminalUsageLimit(
  row: AgentStatusIpcPayload,
  now: number
): AutomaticSwitchTerminalLimit | null {
  const failure = row.mainAgent?.failure
  if (failure?.error !== 'usage_limit_exceeded') {
    return null
  }
  const limit = failure.usageLimit
  if (limit) {
    const blocker = limit.blockers?.[0]
    if (
      limit.blockers?.length === 1 &&
      blocker?.provider === 'codex' &&
      blocker.scope === 'window' &&
      blocker.resetsAt === undefined
    ) {
      const reset = codexUsageLimitResetFromText(
        failure.message ?? '',
        row.mainAgent?.stateStartedAt ?? now
      )
      if (reset !== undefined) {
        return usageLimitFromBlockers([{ ...blocker, resetsAt: reset }]) ?? limit
      }
    }
    return limit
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
    cut: terminalCut(turnEndedAt, limit),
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

export function terminalCut(turnEndedAt: number, limit: AutomaticSwitchTerminalLimit) {
  return {
    chain: 0,
    turnItemId: String(turnEndedAt),
    turnEndedAt,
    ...(limit.resetsAt !== undefined && { resetsAt: limit.resetsAt }),
    ...(limit.window && { window: limit.window }),
    ...(limit.blockers && { blockers: limit.blockers }),
    ...(limit.cause === 'prediction-denied' && { switchOnly: true as const })
  }
}

export function isTerminalPaneCurrent(
  deps: Pick<TerminalUsageLimitDeps, 'isSwitchingEnabled' | 'phaseOf' | 'readHookRow'>,
  isIdle: (phase: ReturnType<TerminalUsageLimitDeps['phaseOf']>) => boolean,
  terminal: NonNullable<AutomaticSwitchAdapter['terminal']>,
  pane: AutomaticSwitchTerminalPane,
  startStamp: number
): boolean {
  const { paneKey } = pane
  const cur = terminal.paneForKey?.(paneKey)
  return (
    deps.isSwitchingEnabled() &&
    isIdle(deps.phaseOf(paneKey)) &&
    deps.readHookRow(paneKey)?.stateStartedAt === startStamp &&
    (!terminal.paneForKey ||
      (cur?.pty.ptyId === pane.pty.ptyId &&
        cur?.pty.incarnationId === pane.pty.incarnationId &&
        cur.session?.id === pane.session?.id))
  )
}

export function classifyTerminalAdapterLimit(
  adapter: AutomaticSwitchAdapter | undefined,
  row: AgentStatusIpcPayload,
  now: number
) {
  const limit = adapter?.terminal?.limit?.(row, now) ?? null
  return adapter && limit && !limit.cause
    ? { provider: adapter.provider, label: adapter.label, limit }
    : null
}
