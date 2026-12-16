import { awaitWithinDeadline } from '../../../../shared/concurrency/promise-timeout-fallback'
import { cutCooldownResetAt } from '../../../../shared/settings/host-owned-settings'
import { automaticSwitchCutIdentity } from '../../../providers/accounts/automatic-account-switch'
import { trackTerminalSwitchContinued } from '../../../telemetry/automatic-account-switch-telemetry'
import { canActOnTerminalLimit, noteFreshOffHostLimit } from './terminal-usage-limit-cooldown'
import type {
  AutomaticAccountSwitchResult,
  AutomaticSwitchProvider
} from '../../../providers/accounts/automatic-switch-adapter'
import {
  isTerminalAccountSpent,
  terminalCut,
  terminalSwitchReasonOutcome,
  type TerminalLimitSwitchOutcome,
  type TerminalUsageLimitDeps
} from './terminal-usage-limit-detect'
import {
  maybeRememberTerminalOnward,
  moveLimitedTerminalPane,
  runTerminalSwitch,
  type PendingTerminalOnward
} from './terminal-usage-limit-onward'

export type InFlightTerminalSwitch = {
  account: string | null
  promise: Promise<AutomaticAccountSwitchResult | undefined>
}

async function joinOrRunTerminalSwitch(
  args: Omit<Parameters<typeof runTerminalSwitch>[0], 'hostLaunchHome'> & {
    inFlightMap: Map<AutomaticSwitchProvider, InFlightTerminalSwitch>
    resetAt: number
    deps: Pick<TerminalUsageLimitDeps, 'readCooldowns' | 'now' | 'hostLaunchHome'>
    deadline: number
    onSwitchCommitted: () => void
  }
) {
  const { inFlightMap, adapter, account, limit, resetAt, onward, deps, isCurrent, deadline } = args
  const { provider } = adapter
  const shared = provider !== 'antigravity' ? inFlightMap : undefined
  const needsSwitch = () =>
    limit.cause === 'prediction-denied' ||
    onward !== undefined ||
    resetAt > deps.now() ||
    isTerminalAccountSpent(adapter, account, deps.readCooldowns(provider), deps.now(), limit.group)
  for (
    let attempt = 0;
    attempt < 2 && adapter.terminal!.hostAccount() === account && needsSwitch();
    attempt++
  ) {
    const inFlight = shared?.get(provider)
    if (inFlight) {
      const joined = await awaitWithinDeadline(inFlight.promise, deadline, deps.now)
      if (!joined.ok || (inFlight.account === account && joined.value !== undefined)) {
        return joined
      }
      continue
    }
    let active = isCurrent()
    if (!active) {
      return { ok: false as const }
    }
    const promise = runTerminalSwitch({
      ...args,
      hostLaunchHome: deps.hostLaunchHome,
      isCurrent: () => active && isCurrent()
    })
    shared?.set(provider, { account, promise })
    const release = () => {
      if (shared?.get(provider)?.promise === promise) {
        shared.delete(provider)
      }
    }
    void promise.then(release, release)
    const result = await awaitWithinDeadline(promise, deadline, deps.now)
    active = false
    if (result.ok && result.value && !('reasons' in result.value)) {
      args.onSwitchCommitted()
    }
    return result
  }
  return { ok: true as const, value: undefined }
}

const UNMOVED: TerminalLimitSwitchOutcome = { outcome: 'unmoved' }

export async function continueLimitedTerminal(
  args: Omit<Parameters<typeof runTerminalSwitch>[0], 'paneKey' | 'hostLaunchHome' | 'onward'> & {
    onward: Parameters<typeof runTerminalSwitch>[0]['onward'] | null
    inFlightMap: Map<AutomaticSwitchProvider, InFlightTerminalSwitch>
    pendingOnwardByPane: Map<string, PendingTerminalOnward>
    deps: TerminalUsageLimitDeps
    now: number
    deadline: number
    isWake: boolean
    stateStartedAt: () => number
    canContinue: () => boolean
    notifySwitch: () => void
    retainWaiting: (holdUntil?: number | null) => void
    clearWaiting: () => void
  }
): Promise<TerminalLimitSwitchOutcome> {
  const {
    adapter,
    pane,
    row,
    account,
    limit,
    turnEndedAt,
    onward,
    onwardAccount,
    now,
    deadline,
    isWake,
    isCurrent,
    canContinue,
    deps
  } = args
  const { paneKey } = pane
  const terminal = adapter.terminal!
  const agy = adapter.provider === 'antigravity'
  const prediction = limit.cause === 'prediction-denied'
  const resetAt = cutCooldownResetAt({ resetsAt: limit.resetsAt, turnEndedAt }, now)
  const fresh = canActOnTerminalLimit(adapter, account, limit, turnEndedAt, resetAt, now, deps)
  if (!onward && !fresh && !isWake) {
    return UNMOVED
  }
  const retainWaiting = (targetHold?: number | null) => {
    if (
      !onward &&
      !prediction &&
      terminal.resumes &&
      !pane.cannotFollow &&
      canContinue() &&
      isCurrent()
    ) {
      args.retainWaiting(targetHold)
    }
  }
  const recordOffHost = () =>
    (!onward || onward.cause === 'quota') &&
    terminal.hostAccount() !== account &&
    isCurrent() &&
    noteFreshOffHostLimit(adapter, account, limit, turnEndedAt, resetAt, deps.now())
  const recorded = recordOffHost()
  const originalCut = onward?.originalCut ?? terminalCut(turnEndedAt, limit)
  const switched = await joinOrRunTerminalSwitch({
    inFlightMap: args.inFlightMap,
    paneKey,
    pane,
    row,
    adapter,
    limit,
    turnEndedAt,
    resetAt,
    account,
    onward: onward ?? undefined,
    onwardAccount,
    deps: deps,
    isCurrent,
    deadline,
    onSwitchCommitted: args.notifySwitch
  })
  if (!switched.ok || !isCurrent()) {
    return UNMOVED
  }
  const denied = prediction || onward?.cause === 'quota'
  const reason = terminalSwitchReasonOutcome(switched.value, adapter.label, denied)
  const freshLimit = recorded || recordOffHost()
  if (reason && !freshLimit) {
    retainWaiting()
    return reason
  }
  const resumeOnCurrent = Boolean(isWake && !onward && !prediction && resetAt <= deps.now())
  const root = automaticSwitchCutIdentity(`terminal:${paneKey}`, originalCut)
  const ack =
    agy &&
    !!account &&
    (fresh || !!onward || isWake) &&
    (adapter.followHostMove?.(root, account, originalCut.turnEndedAt, !!onward, true) ??
      terminal.hostAccount() !== account)
  if (agy && !ack && !(resumeOnCurrent && terminal.hostAccount() === account)) {
    if (terminal.hostAccount() === account) {
      retainWaiting()
    }
    return UNMOVED
  }
  const outcome = await moveLimitedTerminalPane({
    adapter,
    pane,
    account,
    limit,
    mover: deps.paneMover(),
    deps: deps,
    deadline,
    isCurrent,
    allowSameAccount: resumeOnCurrent,
    onBlockedTarget: retainWaiting,
    canContinue
  })
  if (outcome.outcome === 'moved' && canContinue()) {
    args.clearWaiting()
    maybeRememberTerminalOnward(
      args.pendingOnwardByPane,
      paneKey,
      adapter.provider,
      terminal,
      pane.pty,
      account,
      originalCut,
      outcome,
      deps.readHookRow(paneKey)?.stateStartedAt,
      args.stateStartedAt()
    )
  }
  trackTerminalSwitchContinued(adapter.provider, switched.value, outcome, deps.now() - turnEndedAt)
  return outcome
}
