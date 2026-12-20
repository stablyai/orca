import { SWITCH_LOCAL_OP_TIMEOUT_MS } from '../../../providers/accounts/automatic-switch-onward'
import { withTimeoutResult } from '../../../../shared/concurrency/promise-timeout-fallback'
import { isFableModel } from '../../../../shared/agent-accounts/next-account-in-order'
import type { OrderedAccountProvider } from '../../../../shared/agent-accounts/provider-account-order'
import {
  proactiveSwitchEnabled,
  type AutomaticAccountSwitchSettings
} from '../../../../shared/settings/host-owned-settings'
import type { HostAutomaticSwitchAdapterDeps } from './automatic-switch-host-adapters'
import type { RuntimeStructuredAgentHost } from './runtime-structured-agent-host'

export async function switchAccountForNewLaunch(
  runtime: Pick<RuntimeStructuredAgentHost, 'getAutomaticSwitchRuntime'>,
  settings: AutomaticAccountSwitchSettings | undefined,
  agent: string,
  model?: string
) {
  if (settings && (agent === 'claude' || agent === 'codex') && proactiveSwitchEnabled(settings)) {
    try {
      await runtime.getAutomaticSwitchRuntime().adapters.get(agent)?.switchBeforeLaunch?.(model)
    } catch {
      console.warn('[accounts] Could not select an account for this launch.')
    }
  }
}

export function earlySwitchHandler(
  provider: OrderedAccountProvider,
  deps: HostAutomaticSwitchAdapterDeps,
  flights: {
    getInFlight: () => Promise<void> | null
    setInFlight: (flight: Promise<void> | null) => void
  }
) {
  let launch: { fable: boolean; compatible: boolean } | undefined
  return async (model?: string) => {
    const pending = flights.getInFlight()
    const fable = provider === 'claude' && isFableModel(model)
    if (pending) {
      if (launch && launch.fable !== fable) {
        launch.compatible = false
      }
      await withTimeoutResult(pending, SWITCH_LOCAL_OP_TIMEOUT_MS)
      return
    }
    const request = { fable, compatible: true }
    launch = request
    const deadline = Date.now() + SWITCH_LOCAL_OP_TIMEOUT_MS
    const flight = import('../../../providers/accounts/switch-before-launch').then(
      ({ switchManagedAccountBeforeLaunch }) =>
        switchManagedAccountBeforeLaunch(provider, deps, model, deadline, () => request.compatible)
    )
    flights.setInFlight(flight)
    try {
      await withTimeoutResult(flight, SWITCH_LOCAL_OP_TIMEOUT_MS)
    } finally {
      if (launch === request) {
        launch = undefined
      }
      if (flights.getInFlight() === flight) {
        flights.setInFlight(null)
      }
    }
  }
}
