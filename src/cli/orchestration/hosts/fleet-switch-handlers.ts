import type { CommandHandler } from '../../dispatch/dispatch'
import { printResult } from '../../output/command-result-output'

type FleetSwitchKey = 'experimentalWorkerFleet' | 'experimentalFleetDashboard'

/** Flips one Settings > Experimental fleet switch on the Orca host, which a headless `orca serve` has no window for. */
function setSwitch(key: FleetSwitchKey, enabled: boolean, label: string): CommandHandler {
  return async ({ client, json }) => {
    const result = await client.call('settings.update', { [key]: enabled }, { timeoutMs: 10_000 })
    printResult(result, json, () => `${label} is ${enabled ? 'on' : 'off'}.`)
  }
}

export const ORCHESTRATION_FLEET_SWITCH_HANDLERS: Record<string, CommandHandler> = {
  'orchestration fleet on': setSwitch('experimentalWorkerFleet', true, 'Worker fleet'),
  'orchestration fleet off': setSwitch('experimentalWorkerFleet', false, 'Worker fleet'),
  'orchestration fleet-page on': setSwitch('experimentalFleetDashboard', true, 'Fleet page'),
  'orchestration fleet-page off': setSwitch('experimentalFleetDashboard', false, 'Fleet page')
}
