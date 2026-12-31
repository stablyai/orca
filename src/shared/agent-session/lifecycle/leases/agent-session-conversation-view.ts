import { agentSessionLeaseNeverAcquired } from './agent-session-lease-adjudication'
import type { AgentSessionMovedTo } from '../agent-session-moved-to'
import type { AgentSessionLease, AgentSessionRecord } from '../agent-session-record'

export type AgentSessionConversationView = Readonly<
  ReturnType<typeof agentSessionConversationView>
> & {
  readonly chatMove?: AgentSessionMovedTo
}
export type AgentSessionOwnerObservation = AgentSessionConversationView['ownerObservation']

export function chatMoveNotice(
  move: NonNullable<AgentSessionConversationView['chatMove']>
): string {
  return move.state === 'locked'
    ? `This chat is being moved to ${move.label}.`
    : `This chat continues on ${move.label}.`
}

type ConversationFacts = Omit<AgentSessionRecord, 'lease'> & {
  lease: AgentSessionObservedLease
}

export type AgentSessionObservedLease = Omit<AgentSessionLease, 'minimumNextFence'> & {
  minimumNextFence?: unknown
}

export const AGENT_SESSION_FOUNDING_FENCE = 1

export function agentSessionNeverStarted({
  lease,
  providerHandleChain
}: ConversationFacts): boolean {
  return (
    lease.claimStatus === 'released' &&
    lease.runtimeFence === AGENT_SESSION_FOUNDING_FENCE &&
    lease.minimumNextFence === undefined &&
    lease.ownerProcess === null &&
    lease.reservedSpawnToken === null &&
    lease.handoffStage === null &&
    providerHandleChain.length === 0
  )
}

export function agentSessionConversationView(record: ConversationFacts) {
  const { lease, acquiredAccount: _acquiredAccount, ...conversation } = record
  const {
    claimStatus,
    handoffStage,
    handoffOperationId,
    ownerProcess,
    reservedSpawnToken,
    provenHandleLinkId,
    leaseDeadlineAt,
    lastRenewedAt,
    deathEvidence,
    unreconciled
  } = lease
  return {
    ...conversation,
    currentFence: lease.runtimeFence,
    neverStarted: agentSessionNeverStarted(record),
    leaseNeverAcquired: agentSessionLeaseNeverAcquired(lease),
    ownerObservation: {
      claimStatus,
      handoffStage,
      handoffOperationId,
      ownerProcess,
      reservedSpawnToken,
      provenHandleLinkId,
      leaseDeadlineAt,
      lastRenewedAt,
      deathEvidence,
      unreconciled
    }
  } as const
}
