import { createHash } from 'node:crypto'
import { readAgentSessionFailureFact } from '../../../../shared/agent-session/failures/agent-session-failure'
import {
  AgentSessionRefusalError,
  refuseUnclassified
} from '../../../../shared/agent-session/failures/agent-session-wire-refusals'
import type {
  AttachmentEvidence,
  AttachmentScope
} from '../../agent-session-attachments/agent-session-attachment-evidence'
import {
  isWriterRetryHold,
  journalDomainAdmittedPersonal,
  type QueuedMessageRow
} from './queued-message-table'

// Shared by the host and SQL worker. Keep database access on the worker side.
export function isWriterConflictCard(card: QueuedMessageRow): boolean {
  return (
    card.state === 'returned' &&
    (readAgentSessionFailureFact(card.returnedRejection)?.kind === 'conversationOpenElsewhere' ||
      isWriterRetryHold(card.holdReason)) &&
    journalDomainAdmittedPersonal(card) &&
    card.body.role === 'user' &&
    !card.body.origin &&
    !card.body.command &&
    !card.body.sentAs
  )
}

/** Restore explicit Retry after a pre-handover crash without keeping the diagnostic. */
export function writerRetryMarker(botRetry: boolean | undefined, card: QueuedMessageRow) {
  return botRetry && isWriterConflictCard(card) ? { kind: 'conversationOpenElsewhere' } : null
}

export function refuseWriterDestination(): never {
  throw new AgentSessionRefusalError(
    refuseUnclassified(
      'agent_session_operation_invalid',
      'Return to the original Bot and review this message before retrying.'
    )
  )
}

export function refuseAttachmentRetry(): never {
  throw new AgentSessionRefusalError(
    refuseUnclassified(
      'agent_session_operation_invalid',
      'Orca cannot verify the original attachment. Check the chat and select the file again.'
    )
  )
}

/** Host only. No account identifier, home path or attachment proof goes on the public card. */
export type WriterRetryFacts = {
  writerTarget?: string
  /** Only an affirmative original classification can exempt an unbound draft. */
  nonBotAtAdmission?: true
  attachmentEvidence?: AttachmentEvidence
}

export function needsWriterProtection(
  row: WriterRetryFacts & { card: QueuedMessageRow },
  botHome: boolean | undefined
): boolean {
  return (
    (botHome === true || !!row.writerTarget || row.nonBotAtAdmission !== true) &&
    isWriterConflictCard(row.card)
  )
}

export function writerTarget(key: AttachmentScope): string {
  return createHash('sha256')
    .update(
      JSON.stringify([
        'writer-target-v1',
        key.hostId,
        key.workspaceId,
        key.sessionId,
        key.epoch,
        key.contextEpoch,
        key.messageId,
        key.threadId,
        key.accountContext
      ])
    )
    .digest('hex')
}

/** Echo the revision published with the draft, including moves which don't bump its content revision. */
export function writerRetryRevision(
  target: { sessionId: string; epoch: string },
  card: { messageId: string; position: number; fingerprint: string },
  revision: number,
  queueRevision: number
): string {
  const digest = createHash('sha256')
    .update(
      JSON.stringify([
        target.sessionId,
        target.epoch,
        card.messageId,
        card.position,
        card.fingerprint,
        revision,
        queueRevision
      ])
    )
    .digest('hex')
  return `v1.${digest}`
}
