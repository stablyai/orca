import {
  agentSessionRunPlacement,
  deathEvidenceEndsRun,
  deathEvidenceProvesRelayedRootExit,
  withoutRelayedRunRuntime,
  withRelayedRunRootExited,
  type AgentSessionRunPlacement,
  type AgentSessionRunPlacementLaunch
} from '#shared/agent-session/lifecycle/agent-session-run-placement'
import { acquiredAccountAcrossLease } from '#shared/agent-session/lifecycle/accounts/agent-session-acquired-account'
/** Pure transitions applied by the store in one durable transaction.
 * Writer admission requires reservation, observed process identity and provider-handle proof at one fence. */

import { agentSessionRefusalError } from '#shared/agent-session/failures/agent-session-wire-refusals'
import {
  adjudicateAgentSessionRestart,
  evaluateAgentSessionAcquisition,
  type AgentSessionOwnerProbe
} from '#shared/agent-session/lifecycle/leases/agent-session-lease-adjudication'
import {
  appendAgentSessionProviderHandleLink,
  type AgentSessionProviderHandleLink
} from '#shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import { agentSessionProviderHandleBelongsTo } from '#shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import { nextAgentSessionFence } from '#shared/agent-session/lifecycle/leases/agent-session-next-fence'
import type { AgentSessionDeathEvidence } from '#shared/agent-session/lifecycle/leases/agent-session-death-evidence'
import type {
  AgentSessionLease,
  AgentSessionProcessIdentity,
  AgentSessionRecord
} from '#shared/agent-session/lifecycle/agent-session-record'

export type AgentSessionReservation = {
  spawnToken: string
  claimKeyId: string
  handoffOperationId: string | null
  leaseTtlMs: number
  now: number
}

export function withLease(
  record: AgentSessionRecord,
  lease: AgentSessionLease
): AgentSessionRecord {
  const acquiredAccount = acquiredAccountAcrossLease(record, lease)
  return {
    ...record,
    lease,
    ...(acquiredAccount === undefined ? {} : { acquiredAccount }),
    updatedAt: lease.lastRenewedAt
  }
}

export function assertFence(lease: AgentSessionLease, fence: number): void {
  if (lease.runtimeFence !== fence) {
    throw agentSessionRefusalError('agent_session_checkpoint_stale', { reason: 'leaseMoved' })
  }
  if (lease.unreconciled) {
    throw agentSessionRefusalError('execution_owner_reconciling', { reason: 'hostReconciling' })
  }
}

/** Reserve fence + 1 before spawn; concurrent losers cannot start a process. */
export function reserveAgentSessionOwner(args: {
  record: AgentSessionRecord
  expectedFence: number
  probe: AgentSessionOwnerProbe
  reservation: AgentSessionReservation
}): { record: AgentSessionRecord; disposition: 'reserved' | 'retry-reservation' } {
  const { record, reservation } = args
  const decision = evaluateAgentSessionAcquisition({
    lease: record.lease,
    expectedFence: args.expectedFence,
    handoffOperationId: reservation.handoffOperationId,
    probe: args.probe
  })
  if (decision.decision === 'refused') {
    throw agentSessionRefusalError(decision.code, decision.details)
  }
  if (decision.decision === 'retry-reservation') {
    return { record, disposition: 'retry-reservation' }
  }
  // Preserve proven root exit from pre-fix persisted records before clearing lease.deathEvidence.
  const placement = agentSessionRunPlacement(record)
  const preserved =
    record.lease.ownerProcess === null &&
    placement?.kind === 'relayed' &&
    placement.outcomeLost !== true &&
    deathEvidenceProvesRelayedRootExit(record.lease.deathEvidence, placement.fence)
      ? withRelayedRunRootExited(record, placement.fence)
      : record
  // Clearing the run's own death evidence must not make a later launch recover it.
  const reservable =
    placement && deathEvidenceEndsRun(record.lease.deathEvidence, placement.fence)
      ? withoutRelayedRunRuntime(preserved, placement.fence)
      : preserved
  return {
    disposition: 'reserved',
    record: withLease(reservable, {
      ...record.lease,
      runtimeKind: 'native',
      runtimeFence: decision.nextFence,
      // Reservations may prove provider resume, never perform writer effects.
      handoffStage: 'new-owner-proving',
      provenHandleLinkId: null,
      ownerProcess: null,
      reservedSpawnToken: reservation.spawnToken,
      leaseDeadlineAt: reservation.now + reservation.leaseTtlMs,
      lastRenewedAt: reservation.now,
      handoffOperationId: reservation.handoffOperationId,
      claimKeyId: reservation.claimKeyId,
      claimStatus: 'reserved',
      deathEvidence: null
    })
  }
}

export type AgentSessionProcessIdentityCommit = {
  sessionId: string
  fence: number
  process: AgentSessionProcessIdentity
  /** Absent: the run started in this app. */
  placement?: AgentSessionRunPlacementLaunch
  now: number
}

export function commitAgentSessionProcessIdentity(
  args: AgentSessionProcessIdentityCommit & { record: AgentSessionRecord }
): AgentSessionRecord {
  const { record } = args
  assertFence(record.lease, args.fence)
  if (record.lease.claimStatus !== 'reserved' || record.lease.ownerProcess !== null) {
    throw agentSessionRefusalError('agent_session_ownership_unknown', {
      reason: 'spawnIdentityMismatch'
    })
  }
  if (record.lease.reservedSpawnToken !== args.process.spawnToken) {
    // The child must echo this reservation's token to prove Orca started it.
    throw agentSessionRefusalError('agent_session_ownership_unknown', {
      reason: 'spawnIdentityMismatch'
    })
  }
  const launch = args.placement ?? { kind: 'direct' as const }
  const ownerProcess =
    launch.kind === 'relayed' ? relayedOwnerProcess(launch, args.process) : args.process
  return {
    ...withLease(record, {
      ...record.lease,
      ownerProcess,
      lastRenewedAt: args.now
    }),
    lastRunPlacement:
      launch.kind === 'relayed'
        ? relayedPlacement(launch, { ...args, process: ownerProcess })
        : { kind: 'direct', fence: args.fence }
  }
}

/** Admit the proven owner; record a supplied provider link now or leave it unproven until the adapter reports one. */
export function proveAgentSessionOwner(args: {
  record: AgentSessionRecord
  fence: number
  link?: AgentSessionProviderHandleLink
  now: number
  leaseTtlMs: number
}): AgentSessionRecord {
  const { record } = args
  assertFence(record.lease, args.fence)
  if (
    record.lease.claimStatus !== 'reserved' ||
    record.lease.handoffStage !== 'new-owner-proving' ||
    record.lease.ownerProcess === null
  ) {
    throw agentSessionRefusalError('agent_session_ownership_unknown', {
      reason: 'spawnIdentityMismatch'
    })
  }
  const { link } = args
  if (link && !agentSessionProviderHandleBelongsTo(link.handle, record.provider)) {
    throw new Error('agent_session_provider_handle_provider_mismatch')
  }
  if (link && link.mintedAtFence !== args.fence) {
    throw new Error('agent_session_provider_handle_stale_fence')
  }
  const providerHandleChain = link
    ? appendAgentSessionProviderHandleLink(record.providerHandleChain, link)
    : record.providerHandleChain
  const head = providerHandleChain.at(-1)
  if (link && !head) {
    throw new Error('agent_session_provider_handle_invalid')
  }
  return {
    ...record,
    providerHandleChain,
    lease: {
      ...record.lease,
      handoffStage: null,
      provenHandleLinkId: link && head ? head.linkId : null,
      claimStatus: 'live',
      leaseDeadlineAt: args.now + args.leaseTtlMs,
      lastRenewedAt: args.now,
      handoffOperationId: null
    },
    updatedAt: args.now
  }
}

/** Renew only while the host loop can reprove child identity or still holds it without observed exit. */
export function renewAgentSessionLease(args: {
  record: AgentSessionRecord
  fence: number
  childProbe: AgentSessionOwnerProbe
  now: number
  leaseTtlMs: number
}): AgentSessionRecord {
  const { record } = args
  assertFence(record.lease, args.fence)
  if (record.lease.ownerProcess === null) {
    throw new Error('agent_session_ownership_unknown')
  }
  if (args.childProbe.outcome !== 'identity-matched' || args.childProbe.matchedOn.length === 0) {
    throw new Error('agent_session_ownership_unknown')
  }
  return withLease(record, {
    ...record.lease,
    ownerProcess: reconciledLeaseOwnerProcess(record, record.lease.ownerProcess),
    leaseDeadlineAt: args.now + args.leaseTtlMs,
    lastRenewedAt: args.now
  })
}

/** Only acquisition and proven eviction may move the fence. */
export function evictAgentSessionOwner(args: {
  record: AgentSessionRecord
  expectedFence: number
  probe: AgentSessionOwnerProbe
  now: number
}): AgentSessionRecord {
  const { record } = args
  assertFence(record.lease, args.expectedFence)
  const adjudication = adjudicateAgentSessionRestart({
    lease: record.lease,
    probe: args.probe,
    observedAt: args.now
  })
  if (adjudication.disposition === 'free') {
    // No outstanding owner: clear recovery stage without granting a generation or altering death evidence.
    return withLease(record, {
      ...record.lease,
      handoffStage: null,
      handoffOperationId: null,
      lastRenewedAt: args.now
    })
  }
  if (adjudication.disposition !== 'evicted') {
    throw new Error('agent_session_ownership_unknown')
  }
  const released = releasedAgentSessionLease(
    record,
    adjudication.nextFence,
    adjudication.evidence,
    args.now
  )
  return deathEvidenceProvesRelayedRootExit(adjudication.evidence, record.lease.runtimeFence)
    ? withRelayedRunRootExited(released, record.lease.runtimeFence)
    : released
}

/** Release recovery when identity/stop remains unproven and the dead runtime's transport cannot drive the session.
 * This grants no death evidence: nothing proved the old process gone. */
export function releaseUnprovenAgentSessionOwner(args: {
  record: AgentSessionRecord
  expectedFence: number
  now: number
}): AgentSessionRecord {
  const { record } = args
  assertFence(record.lease, args.expectedFence)
  if (record.lease.handoffStage !== 'recovering') {
    throw new Error('agent_session_ownership_unknown')
  }
  return releasedAgentSessionLease(record, nextAgentSessionFence(record.lease), null, args.now)
}

function releasedAgentSessionLease(
  record: AgentSessionRecord,
  runtimeFence: number,
  deathEvidence: AgentSessionDeathEvidence | null,
  now: number
): AgentSessionRecord {
  return withLease(record, {
    ...record.lease,
    runtimeFence,
    handoffStage: null,
    ownerProcess: null,
    reservedSpawnToken: null,
    claimStatus: 'released',
    lastRenewedAt: now,
    handoffOperationId: null,
    deathEvidence
  })
}

/** Backfill a missing start time (and pooled shared marker) from the shared server's placement
 *  so the lease owner and run placement never disagree. */
function relayedOwnerProcess(
  launch: Extract<AgentSessionRunPlacementLaunch, { kind: 'relayed' }>,
  process: AgentSessionProcessIdentity
): AgentSessionProcessIdentity {
  if (launch.agentStartTimeMs === undefined || process.processStartTimeMs !== null) {
    return process
  }
  return {
    ...process,
    processStartTimeMs: launch.agentStartTimeMs,
    ...(launch.workload ? { shared: true as const } : {})
  }
}

/** Reconcile a pre-fix live lease whose start time was null from its matching same-fence placement. */
function reconciledLeaseOwnerProcess(
  record: AgentSessionRecord,
  ownerProcess: AgentSessionProcessIdentity
): AgentSessionProcessIdentity {
  if (ownerProcess.processStartTimeMs !== null) {
    return ownerProcess
  }
  const placement = agentSessionRunPlacement(record)
  if (
    placement?.kind !== 'relayed' ||
    placement.fence !== record.lease.runtimeFence ||
    placement.agent.processStartTimeMs === null ||
    placement.agent.hostId !== ownerProcess.hostId ||
    placement.agent.pid !== ownerProcess.pid ||
    placement.agent.spawnToken !== ownerProcess.spawnToken
  ) {
    return ownerProcess
  }
  return {
    ...ownerProcess,
    processStartTimeMs: placement.agent.processStartTimeMs,
    ...(placement.workload ? { shared: true as const } : {})
  }
}

/** The run's agent as its exit proof needs it, kept consistent with the lease's owner identity. */
function relayedPlacement(
  { agentStartTimeMs, ...launch }: Extract<AgentSessionRunPlacementLaunch, { kind: 'relayed' }>,
  args: { fence: number; process: AgentSessionProcessIdentity; record: AgentSessionRecord }
): AgentSessionRunPlacement {
  const agent =
    agentStartTimeMs !== undefined && args.process.processStartTimeMs === null
      ? { ...args.process, processStartTimeMs: agentStartTimeMs }
      : args.process
  const previous = agentSessionRunPlacement(args.record)
  const sameRun =
    previous?.kind === 'relayed' &&
    previous.daemon.instance === launch.daemon.instance &&
    previous.relayId === launch.relayId &&
    previous.workload === launch.workload
  return {
    ...launch,
    fence: args.fence,
    agent,
    ...(sameRun ? { launchFence: previous.launchFence ?? previous.fence } : {})
  }
}
