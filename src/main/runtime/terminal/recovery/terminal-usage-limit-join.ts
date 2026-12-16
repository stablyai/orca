import { withTimeoutResult } from '../../../../shared/concurrency/promise-timeout-fallback'
import type { AgentStatusIpcPayload } from '../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import type {
  AutomaticAccountSwitchResult,
  AutomaticSwitchAdapter,
  AutomaticSwitchProvider,
  AutomaticSwitchTerminalLimit,
  AutomaticSwitchTerminalPane
} from '../../../providers/accounts/automatic-switch-adapter'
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
}): Promise<{
  aborted: boolean
  result: AutomaticAccountSwitchResult | undefined
}> {
  const { inFlightMap, adapter, account, limit, resetAt, onward, deps, isCurrent, deadline } = args
  const terminal = adapter.terminal!
  const joinProvider = adapter.provider !== 'antigravity'
  let result: AutomaticAccountSwitchResult | undefined
  const needsSwitch = () =>
    limit.cause === 'prediction-denied' ||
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
    const inFlight = joinProvider ? inFlightMap.get(adapter.provider) : undefined
    if (inFlight) {
      const joined = await awaitWithinDeadline(inFlight.promise, deadline, deps.now)
      if (!joined.ok) {
        return { aborted: true, result: undefined }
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
      return { aborted: true, result: undefined }
    }
    let active = true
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
      isCurrent: () => active && isCurrent()
    })
    const entry: InFlightTerminalSwitch = { account, promise }
    if (joinProvider) {
      inFlightMap.set(adapter.provider, entry)
    }
    const cleanup = () => {
      if (inFlightMap.get(adapter.provider) === entry) {
        inFlightMap.delete(adapter.provider)
      }
    }
    void promise.then(cleanup, cleanup)
    const settled = await awaitWithinDeadline(promise, deadline, deps.now)
    active = false
    if (!settled.ok) {
      return { aborted: true, result: undefined }
    }
    result = settled.value
    break
  }
  return { aborted: false, result }
}
