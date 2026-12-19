import type { CommandHandler } from '../../dispatch/dispatch'
import { printResult } from '../../output/command-result-output'
import { getRequiredStringFlag } from '../../arguments/flags'
import { RuntimeClientError } from '../../runtime/connection/types'
import type {
  HostComputerUse,
  HostFleetRoleResult
} from '../../../shared/orchestration/hosts/host-fleet-role-contract'

function roleText(result: HostFleetRoleResult): string {
  if (result.fleetRole === 'worker') {
    return `${result.name} is a fleet worker: placement may start workers there.`
  }
  return result.fleetRole === 'stopping'
    ? `${result.name} is leaving the fleet: no new work goes there; it is a remote host only once its workers moved away or ended.`
    : `${result.name} is a remote host only.`
}

function offerText(result: { offered: boolean; computerUse: HostComputerUse }): string {
  if (!result.offered) {
    return 'Computer use is not offered to the coordinator.'
  }
  return result.computerUse.state === 'ready'
    ? 'Computer use is offered to the coordinator and ready.'
    : `Computer use is offered to the coordinator but not usable now: ${result.computerUse.reason ?? 'unknown reason'}.`
}

export const ORCHESTRATION_HOST_ROLE_HANDLERS: Record<string, CommandHandler> = {
  'orchestration host-role': async ({ flags, client, json }) => {
    const host = getRequiredStringFlag(flags, 'host')
    const worker = getRequiredStringFlag(flags, 'worker')
    if (worker !== 'on' && worker !== 'off') {
      throw new RuntimeClientError('invalid_argument', '--worker takes on or off.')
    }
    const method =
      worker === 'on' ? 'orchestration.fleetHostUseAsWorker' : 'orchestration.fleetHostStopWorker'
    const result = await client.call<HostFleetRoleResult>(method, { host })
    printResult(result, json, roleText)
  },
  'orchestration fleet computer-use on': async ({ client, json }) => {
    const result = await client.call<{ offered: boolean; computerUse: HostComputerUse }>(
      'orchestration.fleetComputerUseOffer',
      { offer: true }
    )
    printResult(result, json, offerText)
  },
  'orchestration fleet computer-use off': async ({ client, json }) => {
    const result = await client.call<{ offered: boolean; computerUse: HostComputerUse }>(
      'orchestration.fleetComputerUseOffer',
      { offer: false }
    )
    printResult(result, json, offerText)
  }
}
