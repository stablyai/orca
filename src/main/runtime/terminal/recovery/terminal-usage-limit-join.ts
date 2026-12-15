import type { AgentStatusIpcPayload } from '../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import type {
  AutomaticAccountSwitchCut,
  AutomaticAccountSwitchResult,
  AutomaticSwitchAdapter,
  AutomaticSwitchProvider,
  AutomaticSwitchTerminalAdapter,
  AutomaticSwitchTerminalLimit,
  AutomaticSwitchTerminalPane
} from '../../../providers/accounts/automatic-switch-adapter'
import {
  isTerminalPaneAccountsWarm,
  warmTerminalPaneAccounts
} from '../identity/terminal-pane-account-registry'
import type { TerminalOutcomeEntry } from './terminal-outcome-tracking'
import * as verdict from './terminal-limit-verdict'
import { trackTerminalSwitchContinued } from '../../../telemetry/automatic-account-switch-telemetry'
import {
  isTerminalAccountSpent,
  type TerminalLimitSwitchOutcome,
  type TerminalUsageLimitDeps
} from './terminal-usage-limit-detect'
import {
  maybeRememberTerminalOnward,
  moveLimitedTerminalPane,
  runTerminalSwitch,
  terminalSwitchReasonOutcome,
  type ActiveTerminalOnward,
  type PendingTerminalOnward
} from './terminal-usage-limit-onward'

export type InFlightTerminalSwitch = {
  account: string | null
  promise: Promise<AutomaticAccountSwitchResult | undefined>
}

export type TerminalLimitHandleArgs = {
  paneKey: string
  row: AgentStatusIpcPayload
  adapter: AutomaticSwitchAdapter
  limit: AutomaticSwitchTerminalLimit
  now: number
  onward?: ActiveTerminalOnward
  isRestored?: boolean
  isWake?: boolean
  entry?: TerminalOutcomeEntry
  deadline?: number
}

export { awaitWithinDeadline } from './terminal-limit-verdict'

export async function resolveWarmTerminalPane(
  terminal: AutomaticSwitchTerminalAdapter,
  paneKey: string,
  isRestored: boolean,
  deadline: number,
  now: () => number,
  onUnhydrated?: () => void,
  entry?: TerminalOutcomeEntry
): Promise<AutomaticSwitchTerminalPane | null> {
  const warm =
    terminal.warm?.() ??
    (isRestored && !isTerminalPaneAccountsWarm() ? warmTerminalPaneAccounts() : null)
  if (warm && !(await verdict.awaitWithinDeadline(warm, deadline, now)).ok) {
    verdict.noteMoveOutcome(entry, 'timeout')
    return null
  }
  const pane = terminal.paneForKey
    ? terminal.paneForKey(paneKey)
    : await verdict.awaitWithinDeadline(terminal.panes(), deadline, now).then((r) => {
        if (!r.ok) {
          verdict.noteMoveOutcome(entry, 'timeout')
          return null
        }
        return r.value.find((c) => c.paneKey === paneKey) ?? null
      })
  if (!pane) {
    onUnhydrated?.()
  } else if (entry) {
    entry.ptyId ??= pane.pty.ptyId
    entry.incarnationId ??= pane.pty.incarnationId
  }
  return pane
}

export async function joinOrRunTerminalSwitch(args: {
  inFlightMap: Map<AutomaticSwitchProvider, InFlightTerminalSwitch>
  paneKey: string
  pane: AutomaticSwitchTerminalPane
  row: AgentStatusIpcPayload
  adapter: AutomaticSwitchAdapter
  limit: AutomaticSwitchTerminalLimit
  turnEndedAt: number
  resetAt: number
  account: string | null
  onward: ActiveTerminalOnward | undefined
  onwardAccount: string | undefined
  deps: Pick<TerminalUsageLimitDeps, 'hostLaunchHome' | 'readCooldowns' | 'now'>
  isCurrent: () => boolean
  deadline: number
  entry?: TerminalOutcomeEntry
  setOriginalCut: (cut: AutomaticAccountSwitchCut['cut']) => void
}): Promise<{
  aborted: boolean
  result: AutomaticAccountSwitchResult | undefined
  committedSwitch: boolean
}> {
  const { inFlightMap, adapter, account, limit, resetAt, onward, deps, isCurrent, deadline } = args
  const terminal = adapter.terminal!
  let result: AutomaticAccountSwitchResult | undefined
  let committedSwitch = false
  const needsSwitch = () =>
    onward !== undefined ||
    resetAt > deps.now() ||
    isTerminalAccountSpent(
      adapter,
      account,
      deps.readCooldowns(adapter.provider),
      deps.now(),
      limit.group
    )
  for (
    let attempt = 0;
    attempt < 2 && result === undefined && terminal.hostAccount() === account && needsSwitch();
    attempt++
  ) {
    const inFlight = inFlightMap.get(adapter.provider)
    if (inFlight) {
      const joined = await verdict.awaitWithinDeadline(inFlight.promise, deadline, deps.now)
      if (!joined.ok) {
        verdict.noteMoveOutcome(args.entry, 'timeout')
        return { aborted: true, result: undefined, committedSwitch: false }
      }
      if (inFlight.account === account) {
        result = joined.value
        if (attempt === 0) {
          continue
        }
        break
      }
      continue
    }
    if (!isCurrent()) {
      return { aborted: true, result: undefined, committedSwitch: false }
    }
    const promise = runTerminalSwitch({
      paneKey: args.paneKey,
      pane: args.pane,
      row: args.row,
      adapter,
      limit,
      turnEndedAt: args.turnEndedAt,
      account,
      onward,
      onwardAccount: args.onwardAccount,
      hostLaunchHome: deps.hostLaunchHome,
      isCurrent,
      setOriginalCut: args.setOriginalCut
    })
    const entry: InFlightTerminalSwitch = { account, promise }
    inFlightMap.set(adapter.provider, entry)
    const cleanup = () => {
      if (inFlightMap.get(adapter.provider) === entry) {
        inFlightMap.delete(adapter.provider)
      }
    }
    void promise.then(cleanup, cleanup)
    const settled = await verdict.awaitWithinDeadline(promise, deadline, deps.now)
    if (!settled.ok) {
      verdict.noteMoveOutcome(args.entry, 'timeout')
      return { aborted: true, result: undefined, committedSwitch: false }
    }
    result = settled.value
    committedSwitch = Boolean(result && 'movedTo' in result && result.movedTo !== undefined)
    break
  }
  return { aborted: false, result, committedSwitch }
}

export async function finishTerminalLimitMove(args: {
  paneKey: string
  row: AgentStatusIpcPayload
  adapter: AutomaticSwitchAdapter
  pane: AutomaticSwitchTerminalPane
  account: string | null
  limit: AutomaticSwitchTerminalLimit
  turnEndedAt: number
  resetAt: number
  onward: ActiveTerminalOnward | undefined
  isWake: boolean
  isCurrent: () => boolean
  originalCut: AutomaticAccountSwitchCut['cut'] | undefined
  switched: { result: AutomaticAccountSwitchResult | undefined; committedSwitch: boolean }
  pendingOnwardByPane: Map<string, PendingTerminalOnward>
  deps: TerminalUsageLimitDeps
  deadline: number
  entry?: TerminalOutcomeEntry
  retainWaiting: () => void
  clearWaiting: (paneKey: string) => void
  notifyAvailabilityChanged: (
    providers: Iterable<AutomaticSwitchProvider>,
    excludePaneKey?: string
  ) => void
}): Promise<TerminalLimitSwitchOutcome> {
  const { paneKey, row, adapter, pane, account, limit, turnEndedAt, resetAt, onward, isWake } = args
  const reasonOutcome = terminalSwitchReasonOutcome(args.switched.result, adapter.label)
  if (reasonOutcome) {
    args.retainWaiting()
    verdict.applyReasonMeta(args, reasonOutcome)
    return reasonOutcome
  }
  if (!args.isCurrent()) {
    return { outcome: 'unmoved' }
  }
  const now = args.deps.now()
  const allowSameAccount =
    !onward &&
    isWake &&
    adapter.terminal!.hostAccount() === account &&
    resetAt <= now &&
    !isTerminalAccountSpent(
      adapter,
      account,
      args.deps.readCooldowns(adapter.provider),
      now,
      limit.group
    )
  const moved = await moveLimitedTerminalPane({
    adapter,
    pane,
    account,
    limit,
    mover: args.deps.paneMover(),
    deps: args.deps,
    allowSameAccount,
    deadline: args.deadline,
    isCurrent: args.isCurrent,
    entry: args.entry
  })
  if (moved.outcome.outcome === 'moved') {
    args.clearWaiting(paneKey)
    maybeRememberTerminalOnward(
      args.pendingOnwardByPane,
      paneKey,
      adapter.provider,
      adapter.terminal!,
      pane.pty,
      account,
      args.originalCut,
      moved.outcome,
      args.deps.readHookRow(paneKey)?.stateStartedAt,
      row.stateStartedAt
    )
    trackTerminalSwitchContinued(
      adapter.provider,
      args.switched.result,
      moved.outcome,
      args.deps.now() - turnEndedAt
    )
  } else if (moved.targetSpent || (moved.sameAccount && !allowSameAccount)) {
    args.retainWaiting()
  }
  if (args.switched.committedSwitch) {
    args.notifyAvailabilityChanged([adapter.provider], paneKey)
  }
  return moved.outcome
}

export function prepareTerminalLimitEligibility(args: {
  onward: ActiveTerminalOnward | undefined
  isWake: boolean
  turnEndedAt: number
  resetAt: number
  now: number
  adapter: AutomaticSwitchAdapter
  account: string | null
  limit: AutomaticSwitchTerminalLimit
  deps: Pick<TerminalUsageLimitDeps, 'readCooldowns'>
  isCurrent: () => boolean
  clearWaiting: () => void
}): boolean {
  const { onward, isWake, turnEndedAt, resetAt, now, adapter, account, limit, deps, isCurrent } =
    args
  const after = adapter.after()
  if (!onward && !(Number.isFinite(after) && turnEndedAt > after && turnEndedAt <= now)) {
    args.clearWaiting()
    return false
  }
  if (
    !onward &&
    !isWake &&
    resetAt <= now &&
    !isTerminalAccountSpent(
      adapter,
      account,
      deps.readCooldowns(adapter.provider),
      now,
      limit.group
    )
  ) {
    return false
  }
  if (!onward && resetAt > now && adapter.terminal!.hostAccount() !== account && isCurrent()) {
    adapter.terminal!.noteOffHostLimit?.(account, resetAt, now)
  }
  return true
}
