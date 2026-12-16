import { awaitWithinDeadline } from '../../../../shared/concurrency/promise-timeout-fallback'
import type {
  AutomaticAccountSwitchResult,
  AutomaticSwitchProvider
} from '../../../providers/accounts/automatic-switch-adapter'
import { isTerminalAccountSpent, type TerminalUsageLimitDeps } from './terminal-usage-limit-detect'
import { runTerminalSwitch } from './terminal-usage-limit-onward'

export type InFlightTerminalSwitch = {
  account: string | null
  promise: Promise<AutomaticAccountSwitchResult | undefined>
}

export async function joinOrRunTerminalSwitch(
  args: Parameters<typeof runTerminalSwitch>[0] & {
    inFlightMap: Map<AutomaticSwitchProvider, InFlightTerminalSwitch>
    resetAt: number
    deps: Pick<TerminalUsageLimitDeps, 'readCooldowns' | 'now'>
    deadline: number
  }
) {
  const { inFlightMap, adapter, account, limit, resetAt, onward, deps, isCurrent, deadline } = args
  const terminal = adapter.terminal!
  const joinProvider = adapter.provider !== 'antigravity'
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
    attempt < 2 && terminal.hostAccount() === account && needsSwitch();
    attempt++
  ) {
    const inFlight = joinProvider ? inFlightMap.get(adapter.provider) : undefined
    if (inFlight) {
      const joined = await awaitWithinDeadline(inFlight.promise, deadline, deps.now)
      if (!joined.ok || (inFlight.account === account && joined.value !== undefined)) {
        return joined
      }
      continue
    }
    if (!isCurrent()) {
      return { ok: false as const }
    }
    let active = true
    const promise = runTerminalSwitch({ ...args, isCurrent: () => active && isCurrent() })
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
    return settled
  }
  return { ok: true as const, value: undefined }
}
