import { withTimeout } from '../../shared/concurrency/promise-timeout-fallback'
import { LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host/execution-host'
import type { ProviderRelayInfo } from '../daemon/protocol/daemon-provider-relay-protocol'
import { settleEndedProviderRelayTree } from './provider-relay-ended-tree-proof'
import { providerRelayInstanceClient } from './provider-relay-instance-signals'
import { providerRelayChannel } from './provider-relay-channel'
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

const EXIT_PROOF_WAIT_MS = 3_000

/** A lost owner or unreaped abnormal POSIX supervisor exit may leave a detached provider alive. */
function supervisorExitMayLeaveProviderAlive(
  exit: NonNullable<ProviderRelayInfo['exit']>
): boolean {
  if (exit.ownerLost === true) {
    return true
  }
  if (process.platform === 'win32' || exit.closed === true) {
    return false
  }
  return (
    exit.code === 1 ||
    (exit.signal !== null &&
      exit.signal !== 'SIGTERM' &&
      exit.signal !== 'SIGINT' &&
      exit.signal !== 'SIGHUP')
  )
}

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
  if (!client) {
    return 'unknown'
  }
  const listed = await withTimeout(
    providerRelayChannel(client)
      .list(EXIT_PROOF_WAIT_MS, [relayId])
      .catch(() => null),
    EXIT_PROOF_WAIT_MS,
    null
  )
  if (
    !listed ||
    listed.daemonInstance !== daemon.instance ||
    client.getDaemonIdentity()?.launchNonce !== daemon.instance
  ) {
    return 'unknown'
  }
  const info = listed.relays.find((relay) => relay.relayId === relayId)
  if (!info) {
    return listed.inventoryAuthoritative === true ? 'gone' : 'unknown'
  }
  if (info.exit === null) {
    return 'kept'
  }
  if (
    info.pid === null ||
    info.pid !== agent.pid ||
    supervisorExitMayLeaveProviderAlive(info.exit)
  ) {
    return 'unknown'
  }
  const settled = await settleEndedProviderRelayTree(
    info,
    agent,
    EXIT_PROOF_WAIT_MS,
    record.location.wslDistro ? undefined : { client, instance: daemon.instance }
  )
  return keptProviderRelayOutstanding(settled) ||
    keptProviderRelayAttachable(settled, listed.closesFinishedRelays === true, daemon.instance) ||
    settled.treeCloseUnproven === true
    ? 'kept'
    : 'gone'
}
