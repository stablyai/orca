import { SWITCH_LOCAL_OP_TIMEOUT_MS } from '../../../providers/accounts/automatic-switch-onward'
import { withTimeoutResult } from '../../../../shared/concurrency/promise-timeout-fallback'
import { isFableModel } from '../../../../shared/agent-accounts/next-account-in-order'
import type { OrderedAccountProvider } from '../../../../shared/agent-accounts/provider-account-order'
import {
  proactiveSwitchEnabled,
  type AutomaticAccountSwitchSettings
} from '../../../../shared/settings/host-owned-settings'
import type { HostAutomaticSwitchAdapterDeps } from './automatic-switch-host-adapters'
import type { AutomaticSwitch } from '../usage-limits/automatic-switch'

export async function switchAccountForNewLaunch(
  getSwitchRuntime: () => Pick<AutomaticSwitch, 'adapters'>,
  settings: AutomaticAccountSwitchSettings | undefined,
  agent: string,
  model?: string
) {
  if (settings && (agent === 'claude' || agent === 'codex') && proactiveSwitchEnabled(settings)) {
    try {
      await getSwitchRuntime().adapters.get(agent)?.switchBeforeLaunch?.(model)
    } catch {
      console.warn('[accounts] Could not select an account for this launch.')
    }
  }
}

/** The one switch a provider has running, shared by launches, quota stops and blocked resumes. */
export function createSwitchFlights() {
  let inFlight: Promise<void> | null = null
  return {
    getInFlight: () => inFlight,
    setInFlight: (flight: Promise<void> | null) => {
      inFlight = flight
    }
  }
}

export function earlySwitchHandler(
  provider: OrderedAccountProvider,
  deps: HostAutomaticSwitchAdapterDeps,
  flights: ReturnType<typeof createSwitchFlights>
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
