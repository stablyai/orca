import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import {
  withTimeout,
  withTimeoutResult
} from '../../../../shared/concurrency/promise-timeout-fallback'
import type { AgentStatusIpcPayload } from '../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import { automaticSwitchCutIdentity } from '../../../providers/accounts/automatic-account-switch'
import { runTrackedTerminalAccountSwitch } from '../../../telemetry/automatic-account-switch-telemetry'
import type {
  AutomaticAccountSwitchCut,
  AutomaticAccountSwitchResult,
  AutomaticSwitchAdapter,
  AutomaticSwitchOnwardCause,
  AutomaticSwitchProvider,
  AutomaticSwitchTerminalLimit,
  AutomaticSwitchTerminalPane
} from '../../../providers/accounts/automatic-switch-adapter'
import {
  TERMINAL_LIMIT_FOLLOWUP_TIMEOUT_MS as FOLLOWUP_MS,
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
  sessionId?: string
}

export type ActiveTerminalOnward = PendingTerminalOnward & {
  signedOutAt: number
  cause?: AutomaticSwitchOnwardCause
  resetsAt?: number
}

export function takeTerminalOnward(
  map: Map<string, PendingTerminalOnward>,
  paneKey: string,
  row: Pick<AgentStatusIpcPayload, 'mainAgent' | 'stateStartedAt' | 'turnEndDisposition'> | null,
  adapter: { provider: AutomaticSwitchProvider; terminal?: unknown } | undefined,
  limit?: AutomaticSwitchTerminalLimit | null
): ActiveTerminalOnward | null {
  const pending = map.get(paneKey)
  if (!pending) {
    return null
  }
  map.delete(paneKey)
  if (
    !row ||
    !adapter?.terminal ||
    row?.turnEndDisposition === 'ambiguous' ||
    pending.provider !== adapter.provider
  ) {
    return null
  }
  const err = row?.mainAgent?.outcome === 'failure' ? row.mainAgent.failure?.error : undefined
  const isSignedOut =
    (adapter.provider === 'claude' && err === 'authentication_failed') ||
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

export function rememberTerminalOnward<
  P extends {
    session?: { id: string } | null
    pty: { ptyId: string; incarnationId?: string | null }
  }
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
    sessionId: replaced!.session?.id,
    accountId: acct,
    sourceAccountId
  })
}

export function maybeRememberTerminalOnward(
  map: Map<string, PendingTerminalOnward>,
  paneKey: string,
  provider: AutomaticSwitchProvider,
  terminal: NonNullable<AutomaticSwitchAdapter['terminal']>,
  pty: { ptyId: string; incarnationId?: string | null },
  source: string | null,
  cut: AutomaticAccountSwitchCut['cut'],
  outcome: TerminalLimitSwitchOutcome,
  latestStamp: number | undefined,
  startStamp: number
): void {
  if (
    outcome.outcome !== 'moved' ||
    !outcome.continued ||
    (latestStamp !== undefined && latestStamp !== startStamp)
  ) {
    return
  }
  rememberTerminalOnward(map, paneKey, provider, terminal, pty, source, cut)
}

export function withTerminalOnwardCut(
  base: AutomaticAccountSwitchCut,
  originalCut: AutomaticAccountSwitchCut['cut'],
  onward: ActiveTerminalOnward | undefined,
  onwardAccountId: string | undefined
): AutomaticAccountSwitchCut {
  if (!onward || !onwardAccountId) {
    return base
  }
  const { signedOutAt, cause, resetsAt } = onward
  return {
    ...base,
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

export async function moveTerminalPaneIfSpent(args: {
  paneKey: string
  adapter: AutomaticSwitchAdapter
  pane: AutomaticSwitchTerminalPane
  account: string | null
  mover: AutomaticPaneMover
  deps: Pick<TerminalUsageLimitDeps, 'readCooldowns' | 'now'>
  limitMove: ReturnType<AutomaticPaneMover['noteLimitedPane']> | undefined
  continueAfterLimit: boolean
  acknowledgedSwitch?: boolean
  canMove?: () => boolean
}): Promise<TerminalLimitSwitchOutcome> {
  const { paneKey, adapter, pane, account, mover, deps, limitMove, continueAfterLimit } = args
  const terminal = adapter.terminal!
  if (
    continueAfterLimit &&
    !(await withTimeoutResult(mover.whenIdle(adapter.provider), FOLLOWUP_MS)).ok &&
    !limitMove?.followupAccepted
  ) {
    return { outcome: 'unmoved' }
  }
  const current = terminal.paneForKey?.(paneKey)
  const alreadyMoved = Boolean(
    current &&
    (current.pty.ptyId !== pane.pty.ptyId ||
      current.pty.incarnationId !== pane.pty.incarnationId) &&
    (adapter.provider !== 'antigravity' ||
      (pane.session?.id && current.session?.id === pane.session.id)) &&
    terminal.paneAccount(current) === terminal.hostAccount()
  )
  const target = terminal.hostAccount()
  const cooldowns = deps.readCooldowns(adapter.provider)
  const now = deps.now()
  // Claude and Codex cooldowns cover a whole login, so a cooling selected login is no target.
  const targetSpent =
    (adapter.provider === 'claude' || adapter.provider === 'codex') &&
    isTerminalAccountSpent(adapter, target, cooldowns, now)
  const spent =
    target !== account &&
    (args.canMove?.() ?? true) &&
    (args.acknowledgedSwitch || isTerminalAccountSpent(adapter, account, cooldowns, now)) &&
    !targetSpent
  let live = true
  const currentMove = () => live && (args.canMove?.() ?? true)
  const move = () =>
    mover.movePane(adapter.provider, terminal, pane, { continueAfterLimit, current: currentMove })
  const moved =
    !!limitMove?.followupAccepted ||
    alreadyMoved ||
    (spent && (await withTimeout(move(), FOLLOWUP_MS, false)))
  live = false
  const sameSession = () =>
    adapter.provider !== 'antigravity' ||
    (pane.session?.id && terminal.paneForKey?.(paneKey)?.session?.id === pane.session.id)
  if (!moved || !sameSession()) {
    return { outcome: 'unmoved' }
  }
  const ptyId = continueAfterLimit ? terminal.paneForKey?.(paneKey)?.pty.ptyId : undefined
  const followup = continueAfterLimit
    ? (limitMove?.followupAccepted ?? (ptyId ? mover.followupAccepted(ptyId) : null))
    : null
  const accepted = followup ? await withTimeoutResult(followup, FOLLOWUP_MS) : null
  return { outcome: 'moved', continued: accepted?.ok === true && accepted.value && !!sameSession() }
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
}): Promise<AutomaticAccountSwitchResult | undefined> {
  const lookup = await withTimeoutResult(args.hostLaunchHome(args.adapter.provider), FOLLOWUP_MS)
  const home = lookup.ok && lookup.value
  if (!home || !args.isCurrent()) {
    return undefined
  }
  const base = buildTerminalSwitchCut({ ...args, terminal: args.adapter.terminal!, home })
  const cut = withTerminalOnwardCut(
    base,
    args.onward?.originalCut ?? base.cut,
    args.onward,
    args.onwardAccount
  )
  let live = true
  const current = () => live && args.isCurrent()
  const result = await withTimeoutResult(
    runTrackedTerminalAccountSwitch(args.adapter.provider, () =>
      args.adapter.switch({
        provider: args.adapter.provider,
        hostId: LOCAL_EXECUTION_HOST_ID,
        cuts: [cut],
        isCurrent: current,
        commitAtCut: async (_trigger, run) => (current() ? run() : undefined)
      })
    ),
    FOLLOWUP_MS
  )
  live = false
  const answer = result.ok ? result.value : undefined
  return answer && 'deferred' in answer && !answer.reasons.length ? undefined : answer
}
