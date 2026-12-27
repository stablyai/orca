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
  type AutomaticPaneMover
} from '../../session-lifecycle/projection/automatic-pane-move'
import {
  buildTerminalSwitchCut,
  isTerminalAccountSpent,
  type TerminalLimitSwitchOutcome,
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
  canContinue?: () => boolean
}): Promise<TerminalLimitSwitchOutcome> {
  const { adapter, pane, account, limit, mover, deps, deadline, isCurrent } = args
  const terminal = adapter.terminal!
  const target = terminal.hostAccount()
  const now = deps.now()
  const cooldowns = deps.readCooldowns(adapter.provider, now)
  if (target === account || isTerminalAccountSpent(adapter, target, cooldowns, now, limit.group)) {
    return { outcome: 'unmoved' }
  }
  let finish: ((accepted: boolean) => void) | undefined | null
  const moveResult = await mover.movePane(adapter.provider, terminal, pane, {
    beforeFollowup: (ptyId) => {
      if (finish !== null) {
        finish = rememberTerminalOnward(args, ptyId, target)
      }
    },
    target,
    worker: args.worker,
    deadline,
    now: deps.now,
    canContinue: args.canContinue,
    isCurrent: () =>
      (isCurrent?.() ?? true) &&
      terminal.paneAccount(pane) === account &&
      adapter.targetHold?.(target, limit.group, deps.now()) === undefined
  })
  if (!moveResult.moved) {
    finish?.(false)
    finish = null
    if (moveResult.reason === 'foreground_unknown' || moveResult.reason === 'foreground_other') {
      return { outcome: 'unmoved', reason: moveResult.reason }
    }
    return moveResult.reason === UNSENT_INPUT
      ? {
          outcome: 'unmoved',
          reasonText: 'It stayed on this account because its prompt has unsent text.'
        }
      : { outcome: 'unmoved' }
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
  const continued = accepted?.ok === true && accepted.value
  finish?.(sameSession && continued)
  finish = null
  return sameSession ? { outcome: 'moved', continued } : { outcome: 'unmoved' }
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
  const { isCurrent } = args
  const home = await args.hostLaunchHome(args.adapter.provider)
  if (!home || !isCurrent()) {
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
        isCurrent,
        commitAtCut: async (_trigger, run) => (isCurrent() ? run() : undefined)
      })
  )
  return answer && 'deferred' in answer && !answer.reasons.length ? undefined : answer
}
