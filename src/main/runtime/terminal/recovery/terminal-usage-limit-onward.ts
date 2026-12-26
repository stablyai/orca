import {
  isTerminalHoldReason,
  type TerminalHoldReason,
  type TerminalMoveOutcome
} from '#shared/telemetry/schemas/telemetry-automatic-account-switch-event-schemas'
import type { continueLimitedTerminal } from './terminal-usage-limit-join'
import type { TerminalOutcomeEntry } from './terminal-outcome-tracking'
import * as claudeOnward from './claude-terminal-onward-gate'
import type { PaneRestartWorker } from '../lifecycle/pane-restart-worker'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import { withTimeoutResult } from '../../../../shared/concurrency/promise-timeout-fallback'
import type { AgentStatusIpcPayload } from '../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import { automaticSwitchCutIdentity } from '../../../providers/accounts/automatic-account-switch'
import {
  runTrackedTerminalAccountSwitch,
  type trackAutomaticAccountSwitchAttempt
} from '../../../telemetry/automatic-account-switch-telemetry'
import type {
  AutomaticAccountSwitchCut,
  AutomaticAccountSwitchResult,
  AutomaticAccountSwitchSourceProof,
  AutomaticSwitchAdapter,
  AutomaticSwitchOnwardCause,
  AutomaticSwitchProvider,
  AutomaticSwitchTerminalLimit,
  AutomaticSwitchTerminalPane
} from '../../../providers/accounts/automatic-switch-adapter'
import {
  TERMINAL_LIMIT_FOLLOWUP_TIMEOUT_MS as FOLLOWUP_MS,
  UNSENT_INPUT,
  type AutomaticPaneMoveResult,
  type AutomaticPaneMover
} from '../../session-lifecycle/projection/automatic-pane-move'
import {
  buildTerminalSwitchCut,
  isTerminalAccountSpent,
  type TerminalUsageLimitDeps
} from './terminal-usage-limit-detect'
import { paneIdentityKey } from '../../../../shared/workspace-layout/stable-pane-id'

export type PendingTerminalOnward = {
  provider: AutomaticSwitchProvider
  originalCut: AutomaticAccountSwitchCut['cut']
  originalId: string
  cutId: string
  ptyId: string
  incarnationId: string | null | undefined
  accountId: string
  sourceAccountId: string | null
  sessionId?: string
  hop: number
  launchToken?: string
  opening?: TerminalOutcomeEntry['opening']
}

export type ActiveTerminalOnward = PendingTerminalOnward & {
  signedOutAt: number
  cause?: AutomaticSwitchOnwardCause
  resetsAt?: number
}

export function takeTerminalOnward(
  map: Map<string, PendingTerminalOnward>,
  paneKey: string,
  row: AgentStatusIpcPayload | null,
  adapter: { provider: AutomaticSwitchProvider; terminal?: unknown } | undefined,
  limit?: AutomaticSwitchTerminalLimit | null
) {
  // Authority transfer removes the working row before the replacement row arrives.
  if (!row || !map.size) {
    return null
  }
  const key = paneIdentityKey(paneKey)
  const pending = map.get(key)
  if (!pending || claudeOnward.isPendingClaudeResume(pending, row)) {
    return null
  }
  if (
    pending.provider === 'claude' &&
    pending.opening &&
    !claudeOnward.matchesClaudeOpening(pending, row)
  ) {
    return null
  }
  map.delete(key)
  if (
    !adapter?.terminal ||
    row.turnEndDisposition === 'ambiguous' ||
    pending.provider !== adapter.provider
  ) {
    return null
  }
  if (adapter.provider === 'claude') {
    return claudeOnward.takeClaudeTerminalOnward(pending, row)
  }
  const err = row.mainAgent?.outcome === 'failure' ? row.mainAgent.failure?.error : undefined
  const isSignedOut =
    (adapter.provider === 'codex' && err === 'unauthorized') ||
    (adapter.provider === 'antigravity' &&
      (err === 'authentication_failed' || err === 'unauthorized' || err === 'unauthenticated'))
  const at = row.mainAgent?.stateStartedAt ?? row.stateStartedAt
  if (isSignedOut) {
    return { ...pending, signedOutAt: at }
  }
  if (adapter.provider !== 'antigravity' || !limit) {
    return null
  }
  const cause = limit.cause ?? 'quota'
  return {
    ...pending,
    signedOutAt: at,
    cause,
    ...(cause === 'quota' && limit.resetsAt !== undefined && { resetsAt: limit.resetsAt })
  }
}

export function maybeRememberTerminalOnward(
  context: Parameters<typeof continueLimitedTerminal>[0],
  originalCut: AutomaticAccountSwitchCut['cut'],
  originalId: string,
  hop: number
): void {
  const {
    pendingOnwardByPane: map,
    entry,
    account: sourceAccountId,
    adapter,
    terminal,
    row
  } = context
  const { paneKey, pty, session } = context.pane
  const { provider } = adapter
  const latest = context.deps.readHookRow(paneKey)
  const allowed =
    provider === 'claude'
      ? claudeOnward.canRememberClaudeTerminalOnward(latest, entry, row, session?.id)
      : !latest || latest.stateStartedAt === entry.stateStartedAt
  if (!allowed) {
    return
  }
  const replaced = terminal.paneForKey?.(paneKey)
  if (
    !replaced ||
    (replaced.pty.ptyId === pty.ptyId && replaced.pty.incarnationId === pty.incarnationId) ||
    (provider === 'claude' && (!replaced.pty.launchToken || replaced.session?.id !== session?.id))
  ) {
    return
  }
  const acct = terminal.paneAccount(replaced)
  if (typeof acct !== 'string' || acct === sourceAccountId) {
    return
  }
  const key = paneIdentityKey(paneKey)
  map.delete(key)
  if (map.size >= 64) {
    map.delete(map.keys().next().value!)
  }
  map.set(key, {
    provider,
    originalCut,
    originalId,
    cutId: automaticSwitchCutIdentity(originalId, originalCut),
    ptyId: replaced.pty.ptyId,
    incarnationId: replaced.pty.incarnationId,
    sessionId: replaced.session?.id,
    accountId: acct,
    sourceAccountId,
    hop,
    launchToken: provider === 'claude' ? (replaced.pty.launchToken ?? undefined) : undefined,
    opening:
      provider === 'claude' ? (entry.opening ?? claudeOnward.liveClaudeOpening(latest)) : undefined
  })
}

export type TerminalSwitchOnward = Pick<
  ActiveTerminalOnward,
  'originalId' | 'originalCut' | 'signedOutAt' | 'cause' | 'resetsAt'
>

export function withTerminalOnwardCut(
  base: AutomaticAccountSwitchCut,
  originalCut: AutomaticAccountSwitchCut['cut'],
  onward: TerminalSwitchOnward | undefined,
  onwardAccountId: string | undefined
): AutomaticAccountSwitchCut {
  if (!onward || !onwardAccountId) {
    return base
  }
  const { signedOutAt, cause, resetsAt } = onward
  return {
    ...base,
    id: onward.originalId,
    cut: originalCut,
    launchedAccountId: onwardAccountId,
    onward: {
      accountId: onwardAccountId,
      signedOutAt,
      ...(cause ? { cause } : {}),
      ...(resetsAt !== undefined ? { resetsAt } : {})
    }
  }
}

export function resolveTerminalOnwardAccount(
  onward: ActiveTerminalOnward | undefined,
  adapter: Pick<AutomaticSwitchAdapter, 'onwardAccount' | 'followHostMove'>,
  pane: AutomaticSwitchTerminalPane,
  paneAccount: string | null | undefined
): string | undefined | null {
  if (
    !onward ||
    pane.pty.ptyId !== onward.ptyId ||
    pane.pty.incarnationId !== onward.incarnationId ||
    pane.session?.id !== onward.sessionId
  ) {
    // A new session's own limit starts a fresh walk. A sign-out alone cannot start one.
    return onward?.cause ? null : undefined
  }
  if (paneAccount !== onward.accountId || onward.accountId === onward.sourceAccountId) {
    return undefined
  }
  const { cutId, accountId, originalCut, cause } = onward
  const follow = adapter.followHostMove
  return (
    adapter.onwardAccount?.(cutId, undefined, accountId) ??
    (cause && follow?.(cutId, accountId, originalCut.turnEndedAt, true, false)
      ? accountId
      : undefined)
  )
}

type Refusal = Extract<AutomaticPaneMoveResult, { moved: false }>['reason']
const restartHolds: Record<Exclude<Refusal, TerminalHoldReason>, TerminalHoldReason> = {
  timeout: 'move_timeout',
  kept_old_account: 'target_unavailable',
  error: 'move_error',
  disabled: 'superseded',
  not_eligible: 'superseded',
  stale_pane: 'superseded',
  worker_unavailable: 'superseded',
  turn_started: 'superseded',
  cannot_follow: 'missing_session',
  viewer_cannot_follow: 'restart_unavailable',
  saved_layout_differs: 'restart_unavailable',
  restart_in_progress: 'restart_unavailable',
  busy: 'restart_unavailable',
  account_preparation_failed: 'restart_unavailable',
  resume_save_failed: 'restart_unavailable',
  resume_in_progress: 'shared_session',
  resume_conflict: 'shared_session',
  preflight_failed: 'move_error',
  wrong_successor: 'launch_binding',
  history_unavailable: 'history_timeout',
  foreground_unverified: 'foreground_unknown'
}

export async function moveLimitedTerminalPane(args: {
  adapter: AutomaticSwitchAdapter
  pane: AutomaticSwitchTerminalPane
  account: string | null
  limit: AutomaticSwitchTerminalLimit
  worker?: PaneRestartWorker
  mover: AutomaticPaneMover
  deps: Pick<TerminalUsageLimitDeps, 'readCooldowns' | 'now'>
  deadline: number
  isCurrent?: () => boolean
  canContinue?: () => boolean
}): Promise<TerminalMoveOutcome> {
  const { adapter, pane, account, limit, mover, deps, deadline, isCurrent } = args
  const terminal = adapter.terminal!
  const target = terminal.hostAccount()
  const now = deps.now()
  const cooldowns = deps.readCooldowns(adapter.provider, now)
  if (target === account || isTerminalAccountSpent(adapter, target, cooldowns, now, limit.group)) {
    return { outcome: 'unmoved', reason: 'target_unavailable' }
  }
  let hold: TerminalHoldReason | undefined
  let recovered: 'foreground_retry_recovered' | undefined
  const moveResult = await mover.movePane(adapter.provider, terminal, pane, {
    target,
    worker: args.worker,
    onHold: (reason) => {
      hold ??= reason
    },
    onRecovered: () => {
      recovered = 'foreground_retry_recovered'
    },
    deadline,
    now: deps.now,
    canContinue: args.canContinue,
    isCurrent: () =>
      (isCurrent?.() ?? true) &&
      terminal.paneAccount(pane) === account &&
      adapter.targetHold?.(target, limit.group, deps.now()) === undefined
  })
  if (!moveResult.moved) {
    const key = moveResult.reason
    const reason = isTerminalHoldReason(key)
      ? key === 'create_failed' && hold
        ? hold
        : key
      : (hold ?? restartHolds[key])
    return {
      outcome: 'unmoved',
      reason,
      ...(reason === UNSENT_INPUT && {
        reasonText: 'It stayed on this account because its prompt has unsent text.'
      })
    }
  }
  if (moveResult.followupAccepted && args.worker?.stopStarted) {
    await args.worker.workerBound
  }
  const remaining = args.worker?.dispatched
    ? FOLLOWUP_MS
    : Math.min(FOLLOWUP_MS, Math.max(1, deadline - deps.now()))
  const accepted = moveResult.followupAccepted
    ? await withTimeoutResult(moveResult.followupAccepted, remaining)
    : null
  const sameSession =
    adapter.provider !== 'antigravity' ||
    !terminal.paneForKey ||
    terminal.paneForKey(pane.paneKey)?.session?.id === pane.session?.id
  if (!sameSession) {
    return { outcome: 'unmoved', reason: 'superseded' }
  }
  if (accepted?.ok && accepted.value) {
    return { outcome: 'moved', continued: true, reason: recovered }
  }
  const reason = !accepted
    ? 'send_failed'
    : !accepted.ok
      ? 'followup_timeout'
      : (hold ?? 'send_failed')
  return { outcome: 'moved', continued: false, reason }
}

export async function runTerminalSwitch(args: {
  reportAttempt: typeof trackAutomaticAccountSwitchAttempt
  paneKey: string
  pane: AutomaticSwitchTerminalPane
  row: AgentStatusIpcPayload
  adapter: AutomaticSwitchAdapter
  limit: AutomaticSwitchTerminalLimit
  turnEndedAt: number
  account: string | null
  onward: TerminalSwitchOnward | undefined
  onwardAccount: string | undefined
  sourceProof?: AutomaticAccountSwitchSourceProof
  hostLaunchHome: TerminalUsageLimitDeps['hostLaunchHome']
  isCurrent: () => boolean
}): Promise<AutomaticAccountSwitchResult | undefined> {
  const home = await args.hostLaunchHome(args.adapter.provider)
  if (!home || !args.isCurrent()) {
    return undefined
  }
  const base = buildTerminalSwitchCut({ ...args, terminal: args.adapter.terminal!, home })
  const cut = withTerminalOnwardCut(
    args.sourceProof ? { ...base, sourceProof: args.sourceProof } : base,
    args.onward?.originalCut ?? base.cut,
    args.onward,
    args.onwardAccount
  )
  const answer = await runTrackedTerminalAccountSwitch(
    args.adapter.provider,
    args.reportAttempt,
    () =>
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
