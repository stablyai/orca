import type { AgentSessionAccountHome } from '../../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { usageLimitResetsAt } from '../../../../shared/agent-session/failures/agent-session-usage-limit'
import type { AgentStatusIpcPayload } from '../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import type { AgentPhase } from '../../../../shared/agent-status/lifecycle/agent-transitions'
import { antigravityQuotaFailure } from '../../../acp/acp-dialects/antigravity-quota-notice'
import {
  nextAutomaticAccountSwitchState,
  type AccountCooldowns
} from '../../../../shared/settings/host-owned-settings'
import { agyCooldownKey, agyQuotaGroup } from '../../../antigravity/agy-quota-group'
import {
  claudePooledUsageLimit,
  claudeStopFailureFact
} from '../../../claude/structured/journal/claude-usage-limits'
import { codexUsageLimitResetFromText } from '../../../codex/structured/catalog/codex-usage-limits'
import type { AgentPaneChange } from '../../../agent-hooks/observations/agent-transition-detector'
import type {
  AutomaticSwitchAdapter,
  AutomaticSwitchProvider,
  AutomaticSwitchTerminalAdapter,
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
  now: number,
  group?: string
): boolean =>
  adapter.terminal?.isAccountSpent
    ? adapter.terminal.isAccountSpent(accountId, cooldowns, now, group)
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
  const quota = msg ? antigravityQuotaFailure(msg, row.mainAgent?.stateStartedAt ?? now) : null
  return quota
    ? {
        ...(quota.usageLimit?.resetsAt !== undefined && {
          resetsAt: quota.usageLimit.resetsAt
        }),
        group: agyQuotaGroup(row.model)
      }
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
      ...(limit.resetsAt !== undefined && { resetsAt: limit.resetsAt })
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
  if (row && adapter && limit !== null) {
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
  if (row && detected) {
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

export type CooldownStore<T = unknown> = {
  getSettings(): T & { accountCooldowns?: AccountCooldowns }
  updateSettings?(patch: { accountCooldowns?: AccountCooldowns }): void
}

export function offHostLimitRecorder(
  storeForHost: () => CooldownStore | undefined,
  provider: 'claude' | 'codex' | 'antigravity'
): NonNullable<AutomaticSwitchTerminalAdapter['noteOffHostLimit']> {
  return (accountId, resetAt, now, group) => {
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
    if (!key || (settings.accountCooldowns?.[provider]?.[key] ?? 0) >= resetAt) {
      return
    }
    const { accountCooldowns } = nextAutomaticAccountSwitchState(
      settings,
      provider,
      key,
      resetAt,
      [],
      now
    )
    store.updateSettings({ accountCooldowns })
  }
}

export function isFreshTerminalLimit(
  adapter: AutomaticSwitchAdapter,
  ended: number,
  reset: number,
  now: number
): boolean {
  const after = adapter.after()
  return Number.isFinite(after) && ended > after && ended <= now && reset > now
}
