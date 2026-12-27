import { providerRelayRecordsInstalled } from './provider-relay-placed-records'
import { KeptProviderRelayUnreachableError } from './provider-relay-kept-rebind'
import { providerRelayRoute } from './provider-relay-route'
import { providerRelayRunGate, providerRelayRunGateInstalled } from './provider-relay-run-liveness'

/** No route here: a chat whose last run was relayed starts nothing until that agent is proven gone. */
export async function refuseUnprovenUnroutedRun(chatKey: string): Promise<void> {
  // A route asks the run's own daemon later; with neither gate nor records, no host runs here.
  if (
    providerRelayRoute() !== null ||
    (!providerRelayRunGateInstalled() && !providerRelayRecordsInstalled())
  ) {
    return
  }
  // Records without a gate (stopDelivery, a runtime restart) fail closed.
  if ((await providerRelayRunGate(chatKey, 'unknown')) !== 'gone') {
    throw new KeptProviderRelayUnreachableError(chatKey, 'unrouted')
  }
}
