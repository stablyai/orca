import type { PRActionOutput } from '../../../github/pr-watch/pr-action-output'
import { journalItemEchoFields, type JournalItemEcho } from '../projection/journal-item-echo'
import type {
  AgentJournalItemBody,
  AgentJournalProducerLinkage,
  AgentJournalRowAttribution
} from '../../../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentJournalItemIdentity } from '../../../../shared/agent-session/journal/agent-session-journal-identity'
import type { AgentJournalTurnScope } from '../../../../shared/agent-session/journal/agent-session-journal-turn-scope'
import { agentJournalItemKey } from '../../../../shared/agent-session/journal/agent-session-journal-item-key'
import {
  agentJournalLinkageFields,
  namesAgentJournalProducer
} from '../../../../shared/agent-session/journal/agent-session-journal-producer'
import type { JournalLifecycleMutation } from '../durable-rows/journal-row-schema'
import { boundRunningToolOutput } from '../item-lifecycle/journal-payload-bounds'

export type JournalItemAddress =
  | { identity: AgentJournalItemIdentity; itemId?: never }
  | { itemId: string; identity?: never }

export type JournalLifecycleMutationInput = JournalItemAddress &
  (
    | {
        kind: 'item'
        echoOf?: unknown
        body: AgentJournalItemBody
        /** Complete candidate lines for PR Watch when history already cut the output. */
        prActionOutput?: PRActionOutput
        observedAt?: number
        /** Absent means root on creation, existing producer on revision. */
        linkage?: AgentJournalProducerLinkage
        turnScope: AgentJournalTurnScope
        ownerFence?: number
      }
    | { kind: 'tombstone' }
  )

export type JournalLifecycleIdentityMutationInput = JournalLifecycleMutationInput & {
  identity: AgentJournalItemIdentity
}

export function journalLifecycleMutationItemId(mutation: JournalItemAddress): string {
  if (mutation.itemId !== undefined) {
    return mutation.itemId
  }
  return agentJournalItemKey(mutation.identity)
}

/** Batches can create rows from mixed producers; absent linkage explicitly means the session agent. */
export function journalLifecycleItemMutation(
  attribution: AgentJournalRowAttribution & JournalItemEcho & { observedAt?: number },
  identity: AgentJournalItemIdentity,
  body: AgentJournalItemBody
): Extract<JournalLifecycleIdentityMutationInput, { kind: 'item' }> {
  const { turnScope } = attribution
  return {
    kind: 'item',
    identity,
    body,
    turnScope,
    ...(attribution.observedAt === undefined ? {} : { observedAt: attribution.observedAt }),
    ...journalItemEchoFields(attribution),
    ...(namesAgentJournalProducer(attribution)
      ? { linkage: agentJournalLinkageFields(attribution) }
      : {})
  }
}

/** Use identical persisted linkage when measuring and writing mutations. */
export function journalLifecycleMutationRow(
  mutation: JournalLifecycleMutationInput,
  itemId: string,
  revision: number,
  ownerFence: number
): JournalLifecycleMutation {
  return mutation.kind === 'item'
    ? {
        kind: 'item',
        itemId,
        revision,
        body: boundRunningToolOutput(mutation.body),
        ...(mutation.observedAt === undefined ? {} : { observedAt: mutation.observedAt }),
        ...journalItemEchoFields(mutation),
        turnScope: mutation.turnScope,
        ownerFence,
        ...agentJournalLinkageFields(mutation.linkage)
      }
    : { kind: 'tombstone', itemId, revision }
}
