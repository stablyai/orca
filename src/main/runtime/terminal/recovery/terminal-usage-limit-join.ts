import type { PaneRestartWorker } from '../lifecycle/pane-restart-worker'
import { awaitWithinDeadline } from '../../../../shared/concurrency/promise-timeout-fallback'
import { cutCooldownResetAt } from '../../../../shared/settings/host-owned-settings'
import { automaticSwitchCutIdentity } from '../../../providers/accounts/automatic-account-switch'
import { trackTerminalSwitchContinued } from '../../../telemetry/automatic-account-switch-telemetry'
import { canActOnTerminalLimit, noteFreshOffHostLimit } from './terminal-usage-limit-cooldown'
import type {
  AutomaticAccountSwitchResult,
  AutomaticSwitchProvider,
  AutomaticSwitchTerminalAdapter
} from '../../../providers/accounts/automatic-switch-adapter'
import {
  isTerminalAccountSpent,
  terminalCut,
  terminalSwitchReasonOutcome,
  type TerminalLimitSwitchOutcome,
  type TerminalUsageLimitDeps
} from './terminal-usage-limit-detect'
import { workspaceRunsOwnAccount } from '../../../providers/accounts/workspace-account-pin'
import { pinnedPaneOutcome } from './terminal-usage-limit-stays'
import {
  maybeRememberTerminalOnward,
  moveLimitedTerminalPane,
  runTerminalSwitch,
  type ActiveTerminalOnward,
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
  }
) {
  const { inFlightMap, adapter, account, limit, resetAt, onward, deps, isCurrent, deadline } = args
  const { provider } = adapter
  const shared = provider !== 'antigravity' ? inFlightMap : undefined
  const needsSwitch = (now: number) =>
    limit.cause === 'prediction-denied' ||
    onward !== undefined ||
    resetAt > now ||
    isTerminalAccountSpent(adapter, account, deps.readCooldowns(provider, now), now, limit.group)
  for (
    let attempt = 0;
    attempt < 2 && adapter.terminal!.hostAccount() === account && needsSwitch(deps.now());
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
    return result
  }
  return { ok: true as const, value: undefined }
}

export const UNMOVED: TerminalLimitSwitchOutcome = { outcome: 'unmoved' }

export async function continueLimitedTerminal(
  args: Omit<Parameters<typeof runTerminalSwitch>[0], 'hostLaunchHome' | 'onward'> & {
    dispatchId?: string | null
    worker?: PaneRestartWorker
    onward: ActiveTerminalOnward | null
    inFlightMap: Map<AutomaticSwitchProvider, InFlightTerminalSwitch>
    pendingOnwardByPane: Map<string, PendingTerminalOnward>
    terminal: AutomaticSwitchTerminalAdapter
    agy: boolean
    deps: TerminalUsageLimitDeps
    now: number
    deadline: number
    stateStartedAt: () => number
    canContinue: () => boolean
  }
): Promise<TerminalLimitSwitchOutcome> {
  const {
    adapter,
    terminal,
    agy,
    pane,
    paneKey,
    row,
    account,
    limit,
    turnEndedAt,
    onward,
    onwardAccount,
    now,
    deadline,
    isCurrent,
    canContinue,
    deps
  } = args
  const prediction = limit.cause === 'prediction-denied'
  const resetAt = cutCooldownResetAt({ resetsAt: limit.resetsAt, turnEndedAt }, now)
  const fresh = canActOnTerminalLimit(adapter, account, limit, turnEndedAt, resetAt, now, deps)
  if (!onward && !fresh) {
    return UNMOVED
  }
  const recordOffHost = () =>
    (!onward || onward.cause === 'quota') &&
    terminal.hostAccount() !== account &&
    isCurrent() &&
    noteFreshOffHostLimit(adapter, account, limit, turnEndedAt, resetAt, deps.now())
  const recorded = recordOffHost()
  // A sign-out arrives with a synthetic empty limit, so a pinned pane records no cooldown for it.
  const pinnedLimit = onward && !onward.cause ? null : limit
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
    deadline
  })
  if (!switched.ok || !isCurrent() || args.worker?.dispatchId !== args.dispatchId) {
    return UNMOVED
  }
  // A workspace pinned while the switch ran keeps its pane, so it reports why like one pinned before.
  if (workspaceRunsOwnAccount(adapter.provider, pane.pty)) {
    return pinnedPaneOutcome(adapter, pinnedLimit, { account, turnEndedAt, now: deps.now() })
  }
  const denied = prediction || onward?.cause === 'quota'
  const reason = terminalSwitchReasonOutcome(switched.value, adapter.label, denied)
  const freshLimit = recorded || recordOffHost()
  if (reason && !freshLimit) {
    return reason
  }
  const originalId = onward?.originalId ?? `terminal:${paneKey}`
  const root = automaticSwitchCutIdentity(originalId, originalCut)
  const ack =
    agy &&
    !!account &&
    (fresh || !!onward) &&
    (adapter.followHostMove?.(root, account, originalCut.turnEndedAt, !!onward, true) ??
      terminal.hostAccount() !== account)
  if (agy && !ack) {
    return UNMOVED
  }
  const outcome = await moveLimitedTerminalPane({
    adapter,
    pane,
    account,
    limit,
    mover: deps.paneMover(),
    worker: args.worker,
    deps,
    deadline,
    isCurrent,
    canContinue
  })
  // A pin set while the move waited stops it too, so its pane says why like one pinned before.
  if (outcome.outcome === 'unmoved' && workspaceRunsOwnAccount(adapter.provider, pane.pty)) {
    return pinnedPaneOutcome(adapter, pinnedLimit, { account, turnEndedAt, now: deps.now() })
  }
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
    args.stateStartedAt(),
    originalId
  )
  trackTerminalSwitchContinued(adapter.provider, switched.value, outcome, deps.now() - turnEndedAt)
  return outcome
}
