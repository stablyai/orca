import { withTimeoutResult } from '../../../../shared/concurrency/promise-timeout-fallback'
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
import { isTerminalAccountSpent, type TerminalUsageLimitDeps } from './terminal-usage-limit-detect'
import { runTerminalSwitch, type ActiveTerminalOnward } from './terminal-usage-limit-onward'

export type InFlightTerminalSwitch = {
  account: string | null
  promise: Promise<AutomaticAccountSwitchResult | undefined>
}

export function awaitWithinDeadline<T>(
  promise: Promise<T>,
  deadline: number,
  now: () => number
): Promise<{ ok: true; value: T } | { ok: false }> {
  const ms = deadline - now()
  return ms <= 0
    ? Promise.resolve({ ok: false as const })
    : withTimeoutResult(promise, ms).then((r) =>
        r.ok ? { ok: true as const, value: r.value } : { ok: false as const }
      )
}

export async function resolveWarmTerminalPane(
  terminal: AutomaticSwitchTerminalAdapter,
  paneKey: string,
  isRestored: boolean,
  deadline: number,
  now: () => number
): Promise<{ timedOut: true } | { timedOut: false; pane: AutomaticSwitchTerminalPane | null }> {
  const warm =
    terminal.warm?.() ??
    (isRestored && !isTerminalPaneAccountsWarm() ? warmTerminalPaneAccounts() : null)
  if (warm && !(await awaitWithinDeadline(warm, deadline, now)).ok) {
    return { timedOut: true }
  }
  if (terminal.paneForKey) {
    return { timedOut: false, pane: terminal.paneForKey(paneKey) }
  }
  const listed = await awaitWithinDeadline(terminal.panes(), deadline, now)
  return listed.ok
    ? { timedOut: false, pane: listed.value.find((c) => c.paneKey === paneKey) ?? null }
    : { timedOut: true }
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
      const joined = await awaitWithinDeadline(inFlight.promise, deadline, deps.now)
      if (!joined.ok) {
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
    const settled = await awaitWithinDeadline(promise, deadline, deps.now)
    if (!settled.ok) {
      return { aborted: true, result: undefined, committedSwitch: false }
    }
    result = settled.value
    committedSwitch = Boolean(result && 'movedTo' in result && result.movedTo !== undefined)
    break
  }
  return { aborted: false, result, committedSwitch }
}
