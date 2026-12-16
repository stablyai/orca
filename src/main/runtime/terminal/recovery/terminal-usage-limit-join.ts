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
    return result
  }
  return { ok: true as const, value: undefined }
}
