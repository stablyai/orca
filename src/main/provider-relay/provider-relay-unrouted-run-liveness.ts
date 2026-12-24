import { LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host/execution-host'
import { agentProvenGone } from './provider-relay-exit-probes'
import { currentPlacement } from './provider-relay-placed-records'
import type { ProviderRelayRunRecord } from './provider-relay-run-liveness'

/**
 * No route here (a Windows or WSL headless host): no daemon start can be asked, so a local
 * relayed last run is over only once its agent is proven gone. Never `kept`: nothing here can
 * attach it.
 */
export async function unroutedProviderRelayRunLiveness(
  record: ProviderRelayRunRecord,
  waitMs = 3_000
): Promise<'gone' | 'unknown'> {
  const placement = currentPlacement(record)
  if (
    record.location.executionHostId !== LOCAL_EXECUTION_HOST_ID ||
    placement?.kind !== 'relayed'
  ) {
    return 'gone'
  }
  const asker = { chatKey: record.sessionId, current: () => true }
  return (await agentProvenGone(asker, placement.agent, waitMs)) ? 'gone' : 'unknown'
}
