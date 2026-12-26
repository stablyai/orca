import { isDeepStrictEqual as same } from 'node:util'
import {
  agentSessionLeaseIsReleased,
  agentSessionLeasePossiblyWriting
} from '../../../../shared/agent-session/lifecycle/leases/agent-session-lease-adjudication'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import { currentPlacement } from '../../../provider-relay/provider-relay-placed-records'
import {
  providerRelayMayKeepChat,
  providerRelayRoute
} from '../../../provider-relay/provider-relay-route'
import {
  providerRelayRunLiveness,
  unroutedProviderRelayRunLiveness
} from '../../../provider-relay/provider-relay-run-liveness'

export async function moveExitProved(record: AgentSessionRecord, waitMs: number, prior = record) {
  const { lease, location, provider } = record
  const death = lease.deathEvidence
  const run = currentPlacement(record)
  const old = currentPlacement(prior)
  if (
    !agentSessionLeaseIsReleased(lease) ||
    agentSessionLeasePossiblyWriting(lease) ||
    lease.handoffOperationId !== null ||
    lease.ownerProcess !== null ||
    lease.reservedSpawnToken !== null ||
    lease.sessionId !== record.sessionId ||
    location.executionHostId !== LOCAL_EXECUTION_HOST_ID ||
    !run ||
    !old ||
    !same(run, record.lastRunPlacement) ||
    !same(old, prior.lastRunPlacement) ||
    record.sessionId !== prior.sessionId ||
    !death ||
    run.fence !== death.ownerFence ||
    run.fence !== old.fence ||
    run.fence <= 0 ||
    (prior.lease.ownerProcess && prior.lease.runtimeFence !== run.fence) ||
    !['exit-observed', 'pid-absent', 'identity-mismatch'].includes(death.kind)
  ) {
    return false
  }
  if (run.kind === 'direct') {
    return old.kind === 'direct'
  }
  if (
    old.kind !== 'relayed' ||
    run.outcomeLost ||
    old.outcomeLost ||
    waitMs <= 0 ||
    !same({ ...old, rootExited: run.rootExited }, { ...run, rootExited: run.rootExited })
  ) {
    return false
  }
  if (!providerRelayRoute()) {
    return (await unroutedProviderRelayRunLiveness(record, waitMs)) === 'gone'
  }
  return (
    providerRelayMayKeepChat(provider, true) &&
    (await providerRelayRunLiveness(record, {
      fresh: true,
      observe: true,
      requireTreeCloseProof: true,
      waitMs
    })) === 'gone'
  )
}
