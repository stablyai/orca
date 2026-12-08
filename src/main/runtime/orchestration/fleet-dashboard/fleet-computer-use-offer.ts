import type { OrcaRuntimeService } from '../../orca-runtime'
import { OrchestrationError } from '../orchestration-error'
import { refuseWhenWorkerFleetOff } from '../federation/worker-fleet-switch'
import { isPersonCaller } from '../../rpc/methods/orchestration/access/worker-approval-access'
import { forgetComputerUseReading, readOwnComputerUse } from '../../hosts/host-computer-use'
import type { HostComputerUse } from '../../../../shared/orchestration/hosts/host-fleet-role-contract'
import type { FleetActionContext } from './fleet-owner-gate'

/**
 * This host's offer of computer use to work its coordinator places here. Turning it on lets
 * agents drive this desktop, so only a person on this host does it; anyone may turn it off.
 */
export async function setComputerUseOffer(
  runtime: OrcaRuntimeService,
  params: { offer: boolean },
  ctx: FleetActionContext
): Promise<{ offered: boolean; computerUse: HostComputerUse }> {
  if (params.offer) {
    refuseWhenWorkerFleetOff(runtime, 'Offering computer use to the coordinator')
    if (!isPersonCaller(ctx)) {
      throw new OrchestrationError(
        'forbidden',
        'Offering computer use to the coordinator is done by a person in the Orca app on this host (Settings > Experimental > Worker fleet), not from the CLI, an agent or another Orca. No effects were applied.',
        { effectsApplied: false }
      )
    }
  }
  const store = runtime.requireStore()
  if (!store.updateSettings) {
    throw new OrchestrationError(
      'unavailable',
      'This Orca cannot save settings. No effects were applied.',
      { effectsApplied: false }
    )
  }
  store.updateSettings({ fleetOfferComputerUse: params.offer })
  forgetComputerUseReading()
  return {
    offered: params.offer,
    computerUse: await readOwnComputerUse(() => ({ fleetOfferComputerUse: params.offer }))
  }
}
