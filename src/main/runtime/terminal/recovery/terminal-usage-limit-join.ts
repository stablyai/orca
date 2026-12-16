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
  type ActiveTerminalOnward,
  type PendingTerminalOnward
} from './terminal-usage-limit-onward'

import type { TerminalOutcomeEntry } from './terminal-outcome-tracking'
import type { TerminalWaitingQueue, WaitingStop } from './terminal-waiting-queue'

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
    notifySwitch: () => void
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
    void promise
      .then((result) => {
        release()
        if (result && 'movedTo' in result) {
          args.notifySwitch()
        }
      }, release)
      .catch(() => undefined)
    const result = await awaitWithinDeadline(promise, deadline, deps.now)
    active = false
    return result
  }
  return { ok: true as const, value: undefined }
}

export const UNMOVED: TerminalLimitSwitchOutcome = { outcome: 'unmoved' }

export async function continueLimitedTerminal(
  args: Omit<
    Parameters<typeof runTerminalSwitch>[0],
    'hostLaunchHome' | 'onward' | 'paneKey' | 'turnEndedAt'
  > & {
    onward: ActiveTerminalOnward | null
    inFlightMap: Map<AutomaticSwitchProvider, InFlightTerminalSwitch>
    pendingOnwardByPane: Map<string, PendingTerminalOnward>
    entry: TerminalOutcomeEntry
    deps: TerminalUsageLimitDeps
    now: number
    deadline: number
    canContinue: () => boolean
    isWake: boolean
    queue: TerminalWaitingQueue
    waiting?: WaitingStop
  }
): Promise<TerminalLimitSwitchOutcome> {
  const {
    adapter,
    pane,
    entry,
    row,
    account,
    limit,
    onward,
    onwardAccount,
    now,
    deadline,
    isCurrent,
    canContinue,
    deps,
    queue,
    waiting
  } = args
  const { turnEndedAt } = entry
  const { paneKey } = pane
  const terminal = adapter.terminal!
  const agy = adapter.provider === 'antigravity'
  const prediction = limit.cause === 'prediction-denied'
  const resetAt = cutCooldownResetAt({ resetsAt: limit.resetsAt, turnEndedAt }, now)
  const fresh = canActOnTerminalLimit(adapter, account, limit, turnEndedAt, resetAt, now, deps)
  if (!onward && !fresh && !args.isWake) {
    return UNMOVED
  }
  const retain = () => {
    if (waiting && !pane.cannotFollow && isCurrent()) {
      queue.retain(waiting)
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
    deps,
    isCurrent,
    deadline,
    notifySwitch: () => queue.refresh(new Set([adapter.provider]), paneKey)
  })
  if (!switched.ok || !isCurrent()) {
    return UNMOVED
  }
  const denied = prediction || onward?.cause === 'quota'
  const reason = terminalSwitchReasonOutcome(switched.value, adapter.label, denied)
  const freshLimit = recorded || recordOffHost()
  if (reason && !freshLimit) {
    retain()
    return reason
  }
  const sameAccount = args.isWake && !onward && !prediction && resetAt <= deps.now()
  const root = automaticSwitchCutIdentity(`terminal:${paneKey}`, originalCut)
  const ack =
    agy &&
    !!account &&
    (fresh || !!onward || args.isWake) &&
    (adapter.followHostMove?.(root, account, originalCut.turnEndedAt, !!onward, true) ??
      terminal.hostAccount() !== account)
  if (agy && !ack && !(sameAccount && terminal.hostAccount() === account)) {
    if (terminal.hostAccount() === account) {
      retain()
    }
    return UNMOVED
  }
  const outcome = await moveLimitedTerminalPane({
    adapter,
    pane,
    account,
    limit,
    mover: deps.paneMover(),
    deps,
    deadline,
    isCurrent,
    canContinue,
    allowSameAccount: sameAccount,
    onBlockedTarget: retain
  })
  if (outcome.outcome === 'moved') {
    queue.remove(waiting)
    if (canContinue()) {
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
        entry.stateStartedAt
      )
    }
  }
  trackTerminalSwitchContinued(adapter.provider, switched.value, outcome, deps.now() - turnEndedAt)
  return outcome
}
