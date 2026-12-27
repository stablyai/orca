import { isLeadDoneUnderMonitoring } from '#shared/agent-status/lifecycle/agent-lead-status-fold'
import { paneIdentityKey } from '#shared/workspace-layout/stable-pane-id'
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
import { agyQuotaGroup } from '../../../antigravity/accounts/agy-quota-group'
import * as claude from './claude-terminal-limit'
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
import type { AutomaticPaneMover } from '../../session-lifecycle/projection/automatic-pane-move'

export type TerminalLimitSwitchOutcome =
  | { outcome: 'moved'; continued: boolean }
  | {
      outcome: 'unmoved'
      reasonText?: string
      mayContinue?: true
    }
  | { outcome: 'superseded' }

export type TerminalUsageLimitDeps = {
  isSwitchingEnabled: () => boolean
  adapters: () => ReadonlyMap<AutomaticSwitchProvider, AutomaticSwitchAdapter>
  paneMover: () => AutomaticPaneMover
  hostLaunchHome: (provider: AutomaticSwitchProvider) => Promise<AgentSessionAccountHome | null>
  readHookRow: (paneKey: string) => AgentStatusIpcPayload | null
  phaseOf: (paneKey: string) => AgentPhase
  readCooldowns: (
    provider: AutomaticSwitchProvider,
    now: number
  ) => Readonly<Record<string, number>> | undefined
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

export { detectClaudeTerminalUsageLimit } from './claude-terminal-limit'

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
    const limit = claude.detectClaudeTerminalUsageLimit(row, now)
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

export function limitedUnderCommands(row: AgentStatusIpcPayload | null, now: number): boolean {
  const eligible =
    !!row &&
    !row.connectionId &&
    !row.restoredUnconfirmed &&
    !row.isReplay &&
    !row.structuredHost &&
    !row.providerSessionOnly &&
    !row.interactivePrompt &&
    row.turnEndDisposition !== 'ambiguous' &&
    isLeadDoneUnderMonitoring(row) &&
    row.mainAgent?.outcome === 'failure' &&
    (row.agentType === 'antigravity' ||
      (row.agentType === 'claude' && row.claudeCommandsOnly === true))
  const detected = eligible ? detectTerminalUsageLimit(row, now) : null
  return !!detected && detected.limit.cause !== 'prediction-denied'
}

export function terminalLimitKey(row: AgentStatusIpcPayload, end: number): string {
  const session =
    row.agentType === 'claude'
      ? (row.providerSession?.id ?? paneIdentityKey(row.paneKey))
      : row.paneKey
  return `terminal:${row.agentType}:${session}:${end}`
}

export function noteTerminalLimitReached(args: {
  deduper: AutomaticSwitchLimitReachedDeduper
  row: AgentStatusIpcPayload
  provider: AutomaticSwitchProvider
  startedAt: number
  isTurnEnd: boolean
  isRemote: boolean
  switchingEnabled: boolean
  repeatAccount?: () => boolean | undefined
}): void {
  const turnEndedAt =
    claude.claudeLimitTurnEnd(args.row) ??
    args.row.mainAgent?.stateStartedAt ??
    args.row.stateStartedAt
  if (args.isTurnEnd || turnEndedAt >= args.startedAt) {
    args.deduper.emitOnce(terminalLimitKey(args.row, turnEndedAt), {
      provider: args.provider,
      repeatAccount: args.repeatAccount,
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
  isIdle: (phase: AgentPhase) => boolean,
  row: AgentStatusIpcPayload | null | undefined,
  deps: Pick<TerminalUsageLimitDeps, 'readHookRow'>
) {
  const held = change.kind === 'observed' && change.heldFailure
  const seeded = change.kind === 'seeded' && !change.fromTitle
  if (held || (seeded && change.phase === 'working')) {
    if (row === undefined) {
      row = deps.readHookRow(change.paneKey)
    }
    const commands = limitedUnderCommands(row, change.at)
    return {
      row,
      commands,
      isTurnEnd: !!held && commands,
      isRestored: seeded && commands,
      held: held && !commands
    }
  }
  const isTurnEnd =
    change.kind === 'moved'
      ? isIdle(change.to) && !isIdle(change.from)
      : Boolean(claude.observedClaudeLimit(change))
  return {
    row,
    commands: false,
    isTurnEnd,
    isRestored: seeded && isIdle(change.phase),
    held: false
  }
}

export function noteLocalTerminalLimit(
  deduper: AutomaticSwitchLimitReachedDeduper,
  row: AgentStatusIpcPayload | null,
  adapter: AutomaticSwitchAdapter | undefined,
  limit: AutomaticSwitchTerminalLimit | null,
  startedAt: number,
  isTurnEnd: boolean,
  repeatAccount?: () => boolean | undefined
): void {
  if (row && adapter && limit !== null && limit.cause !== 'prediction-denied') {
    noteTerminalLimitReached({
      deduper,
      row,
      provider: adapter.provider,
      repeatAccount,
      startedAt,
      isTurnEnd,
      isRemote: false,
      switchingEnabled: true
    })
  }
}

export function noteDisabledOrRemoteTerminalLimit(
  deduper: AutomaticSwitchLimitReachedDeduper,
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
  adapter: Pick<AutomaticSwitchAdapter, 'provider' | 'label'>,
  suppressReasonText = false
): TerminalLimitSwitchOutcome | undefined {
  if (!result || !('reasons' in result)) {
    return undefined
  }
  const reason = suppressReasonText ? undefined : result.reasons[0]?.reason
  const reasonText = reason && automaticAccountSwitchReasonText(reason, adapter)
  return reasonText ? { outcome: 'unmoved', reasonText } : { outcome: 'unmoved' }
}

export function terminalCut(turnEndedAt: number, limit: AutomaticSwitchTerminalLimit) {
  const { group: _group, cause, ...facts } = limit
  return {
    chain: 0,
    ...facts,
    turnItemId: String(turnEndedAt),
    turnEndedAt,
    ...(cause === 'prediction-denied' && { switchOnly: true as const })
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
