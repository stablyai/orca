import {
  isTerminalHoldReason,
  type TerminalHoldReason,
  type TerminalMoveOutcome
} from '#shared/telemetry/schemas/telemetry-automatic-account-switch-event-schemas'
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
import {
  isManagedQuota,
  type PendingTerminalOnward,
  type ActiveTerminalOnward
} from './terminal-outcome-tracking'

export function takeTerminalOnward(
  map: Map<string, PendingTerminalOnward>,
  paneKey: string,
  row: AgentStatusIpcPayload | null,
  adapter: { provider: AutomaticSwitchProvider; terminal?: unknown } | undefined,
  limit?: AutomaticSwitchTerminalLimit | null,
  matched?: { key: string; pending: PendingTerminalOnward }
) {
  // Authority transfer removes the working row before the replacement row arrives.
  if (!row || !map.size) {
    return null
  }
  const key = matched?.key ?? paneIdentityKey(paneKey)
  const pending = matched?.pending ?? map.get(key)
  if (!pending || (!matched && claudeOnward.isPendingClaudeResume(pending, row))) {
    return null
  }
  if (
    !matched &&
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
  if (adapter.provider === 'claude' && !limit) {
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
  if (!limit) {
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

function rememberTerminalOnward(
  args: Parameters<typeof moveLimitedTerminalPane>[0],
  ptyId: string,
  accountId: string | null
) {
  const { pendingOnwardByPane: map, adapter, pane, account, originalCut, originalId } = args
  const { provider, terminal } = adapter
  const { paneKey, pty } = pane
  const replaced = terminal?.paneForKey?.(paneKey)
  if (
    !replaced ||
    replaced.pty.ptyId !== ptyId ||
    !accountId ||
    accountId === account ||
    (ptyId === pty.ptyId && replaced.pty.incarnationId === pty.incarnationId)
  ) {
    return
  }
  const key = paneIdentityKey(paneKey)
  map.delete(key)
  if (map.size >= 64) {
    map.delete(map.keys().next().value!)
  }
  const pending: PendingTerminalOnward = {
    provider,
    originalCut,
    originalId,
    cutId: automaticSwitchCutIdentity(originalId, originalCut),
    ptyId,
    incarnationId: replaced.pty.incarnationId,
    sessionId: replaced.session?.id,
    accountId,
    hop: args.hop,
    launchToken:
      replaced.session?.id === pane.session?.id
        ? (replaced.pty.launchToken ?? undefined)
        : undefined,
    sourceAccountId: account
  }
  map.set(key, pending)
  return (accepted: boolean) => {
    pending.accepted = accepted
    pending.superseded = provider === 'claude' && args.canContinue?.() === false
    const current = terminal?.paneForKey?.(paneKey)?.pty
    if (
      map.get(key) === pending &&
      (!accepted || current?.ptyId !== ptyId || current.incarnationId !== pending.incarnationId)
    ) {
      map.delete(key)
    }
  }
}

type TerminalSwitchOnward = Pick<
  ActiveTerminalOnward,
  'originalId' | 'originalCut' | 'signedOutAt' | 'cause' | 'resetsAt' | 'noSubscription'
>

function withTerminalOnwardCut(
  base: AutomaticAccountSwitchCut,
  originalCut: AutomaticAccountSwitchCut['cut'],
  onward: TerminalSwitchOnward | undefined,
  onwardAccountId: string | undefined
): AutomaticAccountSwitchCut {
  if (!onward || !onwardAccountId) {
    return base
  }
  const { signedOutAt, cause, resetsAt, noSubscription } = onward
  return {
    ...base,
    id: onward.originalId,
    cut: originalCut,
    launchedAccountId: onwardAccountId,
    onward: {
      accountId: onwardAccountId,
      signedOutAt,
      ...(cause ? { cause } : {}),
      ...(resetsAt !== undefined ? { resetsAt } : {}),
      ...(noSubscription ? { noSubscription } : {})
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
  if (isManagedQuota(onward)) {
    return accountId
  }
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
  hop: number
  pendingOnwardByPane: Map<string, PendingTerminalOnward>
  originalCut: AutomaticAccountSwitchCut['cut']
  originalId: string
  adapter: AutomaticSwitchAdapter
  pane: AutomaticSwitchTerminalPane
  account: string | null
  limit: AutomaticSwitchTerminalLimit
  worker?: PaneRestartWorker
  mover: AutomaticPaneMover
  deps: Pick<TerminalUsageLimitDeps, 'readCooldowns' | 'now'>
  deadline: number
  isCurrent?: () => boolean
  atRest?: () => boolean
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
  let finish: ((accepted: boolean) => void) | undefined | null
  const moveResult = await mover.movePane(adapter.provider, terminal, pane, {
    beforeFollowup: (ptyId) => {
      if (finish !== null) {
        finish = rememberTerminalOnward(args, ptyId, target)
      }
    },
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
    atRest: args.atRest,
    canContinue: args.canContinue,
    isCurrent: () =>
      (isCurrent?.() ?? true) &&
      terminal.paneAccount(pane) === account &&
      adapter.targetHold?.(target, limit.group, deps.now()) === undefined
  })
  const sameTarget = () => terminal.hostAccount() === target
  if (!moveResult.moved) {
    finish?.(false)
    finish = null
    const key = moveResult.reason
    const reason = isTerminalHoldReason(key)
      ? key === 'create_failed' && hold
        ? hold
        : key
      : (hold ?? restartHolds[key])
    const lost =
      (key === 'create_failed' || key === 'kept_old_account') &&
      hold !== 'new_input' &&
      sameTarget()
    return {
      outcome: 'unmoved',
      reason,
      ...(lost && { lost: true as const }),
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
  const successor =
    adapter.provider === 'antigravity' && terminal.paneForKey
      ? terminal.paneForKey(pane.paneKey)?.session?.id
      : pane.session?.id
  const sameSession = successor === pane.session?.id
  const continued = accepted?.ok === true && accepted.value
  finish?.(sameSession && continued)
  finish = null
  if (!sameSession) {
    return {
      outcome: 'unmoved',
      reason: 'superseded',
      ...(!successor &&
        !continued &&
        hold !== 'new_input' &&
        sameTarget() && { lost: true as const })
    }
  }
  if (continued) {
    return { outcome: 'moved', continued: true, reason: recovered }
  }
  const reason = !accepted
    ? 'send_failed'
    : !accepted.ok
      ? 'followup_timeout'
      : (hold ?? 'send_failed')
  return {
    outcome: 'moved',
    continued: false,
    reason,
    ...(reason !== 'new_input' && sameTarget() && { lost: true as const })
  }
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
