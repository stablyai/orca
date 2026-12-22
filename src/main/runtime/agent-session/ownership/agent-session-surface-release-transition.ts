// Last-surface close may release this host's provider root on observed exit, even with unverifiable descendants.
// This proves root exit, not tree death; advance the fence to reject the stopped owner's late effects.

import { agentSessionRefusalError } from '../../../../shared/agent-session/failures/agent-session-wire-refusals'
import {
  MAX_AGENT_SESSION_DEATH_DETAIL_CHARS,
  type AgentSessionRecord
} from '../../../../shared/agent-session/lifecycle/agent-session-record'
import { sliceAtCodeUnitLimit } from '../../../../shared/text/surrogate-safe-text-slice'
import { nextAgentSessionFence } from '../../../../shared/agent-session/lifecycle/leases/agent-session-next-fence'
import {
  withRelayedRunOutcomeLost,
  withRelayedRunRootExited,
  withRelayedRunTreeExited
} from '../../../../shared/agent-session/lifecycle/agent-session-run-placement'
import { assertFence, withLease } from './agent-session-lease-transitions'
import type { AgentSessionRecordStore } from '../records/agent-session-record-store'

export type AgentSessionRecordTransitionStore = Pick<AgentSessionRecordStore, 'updateRecord'>

/** Only this host's owned lease is releasable; handoffs and free leases use other transitions. */
export function isSurfaceReleasableAgentSessionRecord(record: AgentSessionRecord): boolean {
  return (
    record.lease.claimStatus === 'live' &&
    record.lease.handoffStage === null &&
    record.lease.ownerProcess !== null
  )
}

export function releaseAgentSessionOwnerAfterSurfaceClose(args: {
  record: AgentSessionRecord
  expectedFence: number
  now: number
  /** Exit receipt can precede a delayed journal settlement and lease release. */
  deathEvidenceKind?: 'kill-delivered'
  /** Lost relay connection (`hostFault`/`outcomeLost`): exit was not observed from the agent itself. */
  outcomeLost?: true
  /** Provider close confirmed the relayed process tree exited, not just the root process. */
  treeExited?: true
  exitObservedAt?: number
  exitReason?: string
  resumeByMail?: true
  evictedIdle?: true
}): AgentSessionRecord {
  const { record } = args
  assertFence(record.lease, args.expectedFence)
  if (!isSurfaceReleasableAgentSessionRecord(record)) {
    throw agentSessionRefusalError('agent_session_ownership_unknown', { reason: 'leaseMoved' })
  }
  const released = withLease(record, {
    ...record.lease,
    runtimeFence: nextAgentSessionFence(record.lease),
    ownerProcess: null,
    reservedSpawnToken: null,
    claimStatus: 'released',
    handoffStage: null,
    lastRenewedAt: args.now,
    deathEvidence: {
      kind: args.deathEvidenceKind ?? 'exit-observed',
      // A provider's exit reason can carry kilobytes of stderr; a longer detail fails the write.
      detail: args.exitReason
        ? sliceAtCodeUnitLimit(args.exitReason, MAX_AGENT_SESSION_DEATH_DETAIL_CHARS)
        : 'the last surface holding this session released it',
      observedAt: args.exitObservedAt ?? args.now,
      ownerFence: record.lease.runtimeFence,
      ...(args.resumeByMail ? { resumeByMail: true } : {}),
      ...(args.evictedIdle ? { evictedIdle: true } : {})
    }
  })
  if (args.outcomeLost === true) {
    return withRelayedRunOutcomeLost(released, record.lease.runtimeFence)
  }
  if (args.deathEvidenceKind === 'kill-delivered') {
    return released
  }
  return args.treeExited === true
    ? withRelayedRunTreeExited(released, record.lease.runtimeFence)
    : withRelayedRunRootExited(released, record.lease.runtimeFence)
}

export function releaseStoredAgentSessionOwnerAfterSurfaceClose(
  store: AgentSessionRecordTransitionStore,
  args: {
    sessionId: string
    expectedFence: number
    now: number
    deathEvidenceKind?: 'kill-delivered'
    outcomeLost?: true
    treeExited?: true
    exitObservedAt?: number
    exitReason?: string
    resumeByMail?: true
    evictedIdle?: true
  }
): Promise<AgentSessionRecord> {
  return store.updateRecord(args.sessionId, { kind: 'release-surface', args })
}
