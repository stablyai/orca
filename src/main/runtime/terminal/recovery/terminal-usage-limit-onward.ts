import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import { withTimeoutResult } from '../../../../shared/concurrency/promise-timeout-fallback'
import type { AgentStatusIpcPayload } from '../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import { automaticAccountSwitchReasonText } from '../../../providers/accounts/automatic-switch-reason'
import { awaitWithinDeadline, noteMoveOutcome } from './terminal-limit-verdict'
import type { TerminalOutcomeEntry } from './terminal-outcome-tracking'
import { automaticSwitchCutIdentity } from '../../../providers/accounts/automatic-account-switch'
import { runTrackedTerminalAccountSwitch } from '../../../telemetry/automatic-account-switch-telemetry'
import type {
  AutomaticAccountSwitchCut,
  AutomaticAccountSwitchResult,
  AutomaticSwitchAdapter,
  AutomaticSwitchProvider,
  AutomaticSwitchTerminalLimit,
  AutomaticSwitchTerminalPane
} from '../../../providers/accounts/automatic-switch-adapter'
import {
  TERMINAL_LIMIT_FOLLOWUP_TIMEOUT_MS,
  type AutomaticPaneMover
} from '../../session-lifecycle/projection/automatic-pane-move'
import {
  buildTerminalSwitchCut,
  isTerminalAccountSpent,
  type TerminalLimitSwitchOutcome,
  type TerminalUsageLimitDeps
} from './terminal-usage-limit-detect'

export type PendingTerminalOnward = {
  provider: AutomaticSwitchProvider
  originalCut: AutomaticAccountSwitchCut['cut']
  cutId: string
  ptyId: string
  incarnationId: string | null | undefined
  accountId: string
  sourceAccountId: string | null
}

export type ActiveTerminalOnward = PendingTerminalOnward & { signedOutAt: number }

export function takeTerminalOnward(
  map: Map<string, PendingTerminalOnward>,
  paneKey: string,
  row: Pick<AgentStatusIpcPayload, 'mainAgent' | 'stateStartedAt' | 'turnEndDisposition'> | null,
  adapter: { provider: AutomaticSwitchProvider; terminal?: unknown } | undefined
): ActiveTerminalOnward | null {
  const pending = map.get(paneKey)
  if (!pending) {
    return null
  }
  map.delete(paneKey)
  const err = row?.mainAgent?.outcome === 'failure' ? row.mainAgent.failure?.error : undefined
  const ok =
    adapter?.terminal &&
    row?.turnEndDisposition !== 'ambiguous' &&
    pending.provider === adapter.provider &&
    ((adapter.provider === 'claude' && err === 'authentication_failed') ||
      (adapter.provider === 'codex' && err === 'unauthorized') ||
      (adapter.provider === 'antigravity' &&
        (err === 'authentication_failed' || err === 'unauthorized' || err === 'unauthenticated')))
  return ok
    ? { ...pending, signedOutAt: row!.mainAgent!.stateStartedAt ?? row!.stateStartedAt }
    : null
}

export function rememberTerminalOnward<
  P extends { pty: { ptyId: string; incarnationId?: string | null } }
>(
  map: Map<string, PendingTerminalOnward>,
  paneKey: string,
  provider: AutomaticSwitchProvider,
  terminal: {
    paneForKey?: (paneKey: string) => P | null | undefined
    paneAccount: (pane: P) => string | null | undefined
  },
  previousPty: { ptyId: string; incarnationId?: string | null },
  sourceAccountId: string | null,
  originalCut: AutomaticAccountSwitchCut['cut']
): void {
  const replaced = terminal.paneForKey?.(paneKey)
  const isNewIncarnation =
    replaced &&
    (replaced.pty.ptyId !== previousPty.ptyId ||
      replaced.pty.incarnationId !== previousPty.incarnationId)
  const acct = isNewIncarnation ? terminal.paneAccount(replaced) : undefined
  if (typeof acct !== 'string' || acct === sourceAccountId) {
    return
  }
  map.delete(paneKey)
  if (map.size >= 64) {
    map.delete(map.keys().next().value!)
  }
  map.set(paneKey, {
    provider,
    originalCut,
    cutId: automaticSwitchCutIdentity(`terminal:${paneKey}`, originalCut),
    ptyId: replaced!.pty.ptyId,
    incarnationId: replaced!.pty.incarnationId,
    accountId: acct,
    sourceAccountId
  })
}

export function maybeRememberTerminalOnward(
  map: Map<string, PendingTerminalOnward>,
  paneKey: string,
  provider: AutomaticSwitchProvider,
  terminal: NonNullable<AutomaticSwitchAdapter['terminal']>,
  previousPty: { ptyId: string; incarnationId?: string | null },
  sourceAccountId: string | null,
  originalCut: AutomaticAccountSwitchCut['cut'] | undefined,
  outcome: TerminalLimitSwitchOutcome,
  latestStamp: number | undefined,
  startStamp: number
): void {
  if (
    outcome.outcome !== 'moved' ||
    !outcome.continued ||
    !originalCut ||
    (latestStamp !== undefined && latestStamp !== startStamp)
  ) {
    return
  }
  rememberTerminalOnward(
    map,
    paneKey,
    provider,
    terminal,
    previousPty,
    sourceAccountId,
    originalCut
  )
}

export function isTerminalPaneCurrent(
  deps: Pick<TerminalUsageLimitDeps, 'isSwitchingEnabled' | 'phaseOf' | 'readHookRow'>,
  isIdle: (phase: ReturnType<TerminalUsageLimitDeps['phaseOf']>) => boolean,
  terminal: NonNullable<AutomaticSwitchAdapter['terminal']>,
  paneKey: string,
  pane: AutomaticSwitchTerminalPane,
  startStamp: number
): boolean {
  const cur = terminal.paneForKey?.(paneKey)
  return (
    deps.isSwitchingEnabled() &&
    isIdle(deps.phaseOf(paneKey)) &&
    deps.readHookRow(paneKey)?.stateStartedAt === startStamp &&
    (!terminal.paneForKey ||
      (cur?.pty.ptyId === pane.pty.ptyId && cur?.pty.incarnationId === pane.pty.incarnationId))
  )
}

export function withTerminalOnwardCut(
  base: AutomaticAccountSwitchCut,
  originalCut: AutomaticAccountSwitchCut['cut'],
  onward: ActiveTerminalOnward | undefined,
  onwardAccountId: string | undefined
): AutomaticAccountSwitchCut {
  return onward && onwardAccountId
    ? {
        ...base,
        cut: originalCut,
        launchedAccountId: onwardAccountId,
        onward: { accountId: onwardAccountId, signedOutAt: onward.signedOutAt }
      }
    : base
}

export function resolveTerminalOnwardAccount(
  onward: ActiveTerminalOnward | undefined,
  adapter: Pick<AutomaticSwitchAdapter, 'onwardAccount'>,
  pane: AutomaticSwitchTerminalPane,
  paneAccount: string | null | undefined
): string | undefined {
  if (
    !onward ||
    pane.pty.ptyId !== onward.ptyId ||
    pane.pty.incarnationId !== onward.incarnationId ||
    paneAccount !== onward.accountId ||
    onward.accountId === onward.sourceAccountId
  ) {
    return undefined
  }
  return adapter.onwardAccount?.(onward.cutId, undefined, onward.accountId)
}

export async function moveLimitedTerminalPane(args: {
  adapter: AutomaticSwitchAdapter
  pane: AutomaticSwitchTerminalPane
  account: string | null
  limit: AutomaticSwitchTerminalLimit
  mover: AutomaticPaneMover
  deps: Pick<TerminalUsageLimitDeps, 'readCooldowns' | 'now'>
  allowSameAccount?: boolean
  deadline: number
  isCurrent?: () => boolean
  entry?: TerminalOutcomeEntry
}): Promise<{
  outcome: TerminalLimitSwitchOutcome
  targetSpent: boolean
  sameAccount: boolean
}> {
  const {
    adapter,
    pane,
    account,
    limit,
    mover,
    deps,
    allowSameAccount,
    deadline,
    isCurrent,
    entry
  } = args
  if (isCurrent && !isCurrent()) {
    return { outcome: { outcome: 'unmoved' }, targetSpent: false, sameAccount: false }
  }
  const terminal = adapter.terminal!
  const target = terminal.hostAccount()
  const cooldowns = deps.readCooldowns(adapter.provider)
  const now = deps.now()
  const targetSpent = isTerminalAccountSpent(adapter, target, cooldowns, now, limit.group)
  const sameAccount = target === account
  if (targetSpent || (sameAccount && !allowSameAccount)) {
    noteMoveOutcome(entry, 'waiting', adapter.label)
    return { outcome: { outcome: 'unmoved' }, targetSpent, sameAccount }
  }
  const moveOpts = { target, allowSameAccount, deadline, now: deps.now, isCurrent }
  const attempt = await awaitWithinDeadline(
    mover.movePane(adapter.provider, terminal, pane, moveOpts),
    deadline,
    deps.now
  )
  if (!attempt.ok || !attempt.value.moved) {
    const failed = attempt.ok && !attempt.value.moved ? attempt.value : null
    noteMoveOutcome(entry, failed?.reason ?? 'timeout', failed?.ptyId)
    return { outcome: { outcome: 'unmoved' }, targetSpent: false, sameAccount }
  }
  const { ptyId, followupAccepted } = attempt.value
  noteMoveOutcome(entry, 'moved', ptyId)
  const remaining = Math.min(TERMINAL_LIMIT_FOLLOWUP_TIMEOUT_MS, Math.max(1, deadline - deps.now()))
  const accepted = followupAccepted ? await withTimeoutResult(followupAccepted, remaining) : null
  const continued = accepted?.ok === true && accepted.value
  if (followupAccepted && !continued) {
    noteMoveOutcome(entry, 'timeout')
  }
  return {
    outcome: { outcome: 'moved', continued },
    targetSpent: false,
    sameAccount
  }
}

export function terminalSwitchReasonOutcome(
  result: AutomaticAccountSwitchResult | undefined,
  label: string
): TerminalLimitSwitchOutcome | undefined {
  if (!result || !('reasons' in result)) {
    return undefined
  }
  const reason = result.reasons[0]?.reason
  const reasonText = reason && automaticAccountSwitchReasonText(reason, label)
  return reasonText ? { outcome: 'unmoved', reasonText } : { outcome: 'unmoved' }
}

export async function runTerminalSwitch(args: {
  paneKey: string
  pane: AutomaticSwitchTerminalPane
  row: AgentStatusIpcPayload
  adapter: AutomaticSwitchAdapter
  limit: AutomaticSwitchTerminalLimit
  turnEndedAt: number
  account: string | null
  onward: ActiveTerminalOnward | undefined
  onwardAccount: string | undefined
  hostLaunchHome: TerminalUsageLimitDeps['hostLaunchHome']
  isCurrent: () => boolean
  setOriginalCut: (cut: AutomaticAccountSwitchCut['cut']) => void
}): Promise<AutomaticAccountSwitchResult | undefined> {
  const home = await args.hostLaunchHome(args.adapter.provider)
  if (!home) {
    return undefined
  }
  const base = buildTerminalSwitchCut({
    paneKey: args.paneKey,
    pane: args.pane,
    row: args.row,
    terminal: args.adapter.terminal!,
    turnEndedAt: args.turnEndedAt,
    limit: args.limit,
    home,
    account: args.account
  })
  args.setOriginalCut(base.cut)
  const cut = withTerminalOnwardCut(
    base,
    args.onward?.originalCut ?? base.cut,
    args.onward,
    args.onwardAccount
  )
  const answer = await runTrackedTerminalAccountSwitch(args.adapter.provider, () =>
    args.adapter.switch({
      provider: args.adapter.provider,
      hostId: LOCAL_EXECUTION_HOST_ID,
      cuts: [cut],
      isCurrent: args.isCurrent,
      commitAtCut: async (_trigger, run) => (args.isCurrent() ? run() : undefined)
    })
  )
  return answer && 'deferred' in answer && !answer.reasons.length ? undefined : answer
}
