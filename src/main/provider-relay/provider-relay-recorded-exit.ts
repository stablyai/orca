import { withTimeout } from '../../shared/concurrency/promise-timeout-fallback'
import { LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host/execution-host'
import { settleEndedProviderRelayTree } from './provider-relay-ended-tree-proof'
import { processesProvenGone } from './provider-relay-exit-probes'
import { providerRelayInstanceClient } from './provider-relay-instance-signals'
import {
  keptProviderRelayAttachable,
  keptProviderRelayOutstanding
} from './provider-relay-agent-capabilities'
import { currentPlacement } from './provider-relay-placed-records'
import { providerRelayRoute } from './provider-relay-route'
import type {
  ProviderRelayRunLiveness,
  ProviderRelayRunRecord
} from './provider-relay-run-liveness'
import { lookupProviderRelayInstance } from './provider-relay-targeted-lookup'

const EXIT_PROOF_WAIT_MS = 3_000

/** A launch can proceed without a recorded relay. Durable exit evidence requires a positive observation. */
export async function observeRecordedProviderRelayExit(
  record: ProviderRelayRunRecord
): Promise<ProviderRelayRunLiveness> {
  const placement = currentPlacement(record)
  if (
    record.location.executionHostId !== LOCAL_EXECUTION_HOST_ID ||
    placement?.kind !== 'relayed' ||
    placement.workload
  ) {
    return 'unknown'
  }
  const { daemon, relayId, agent } = placement
  const route = providerRelayRoute()
  const client = route
    ? await providerRelayInstanceClient(route.all, daemon.instance, EXIT_PROOF_WAIT_MS)
    : null
  if (client) {
    const listed = await withTimeout(
      lookupProviderRelayInstance(client, daemon.instance, relayId, true, true),
      EXIT_PROOF_WAIT_MS,
      null
    )
    if (listed?.sameStart) {
      if (!listed.info) {
        return 'gone'
      }
      const info = await settleEndedProviderRelayTree(
        listed.info,
        agent,
        EXIT_PROOF_WAIT_MS,
        record.location.wslDistro ? undefined : { client, instance: daemon.instance }
      )
      return keptProviderRelayOutstanding(info) ||
        keptProviderRelayAttachable(info, listed.reportsOutputEnded, daemon.instance) ||
        info.treeCloseUnproven === true
        ? 'kept'
        : 'gone'
    }
  }
  if (record.location.wslDistro || agent.hostId !== LOCAL_EXECUTION_HOST_ID) {
    return 'unknown'
  }
  const proof = await processesProvenGone(record, null, placement, EXIT_PROOF_WAIT_MS, true)
  return proof === 'daemon-and-agent-gone' ? 'gone' : 'unknown'
}
