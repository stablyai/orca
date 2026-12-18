import { isDeepStrictEqual } from 'node:util'
import { writerScope, verifyRetryIntent } from './structured-agent-session-writer-target'
import { agentSessionFailureFact } from '../../../../shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '../../../../shared/agent-session/failures/agent-session-failure-words'
import { AgentSessionRefusalError } from '../../../../shared/agent-session/failures/agent-session-wire-refusals'
import type {
  AgentJournalMessageItem,
  AgentJournalSubmission
} from '../../../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import {
  agentSessionAttachmentReferences,
  agentSessionAttachmentStoreRoot,
  managedMessageAttachments
} from '../../agent-session-attachments/agent-session-attachment-references'
import {
  captureAttachmentEvidence,
  matchesAttachmentEvidence,
  isAttachmentEvidence
} from '../../agent-session-attachments/agent-session-attachment-evidence'
import type { SqlAgentSessionJournal } from '../../agent-session-journal/journal-sql-store'
import type {
  AttachmentEdit,
  AttachmentLookup,
  AttachmentSnapshot
} from '../../agent-session-journal/queued-messages/journal-attachment-check'
import type { QueuedMessageRow } from '../../agent-session-journal/queued-messages/queued-message-table'
import type { StructuredAgentSessionMutationContext } from '../operations/structured-agent-session-mutation-context'
import type { AgentSessionTurnContext } from '../operations/structured-agent-session-turns'
import { StructuredAgentSessionInputNotAdmitted } from './structured-agent-session-input-admission'
import { isLocalBotQueue } from './structured-agent-session-queued-gate'
import {
  isWriterConflictCard,
  refuseAttachmentRetry,
  writerTarget,
  type WriterRetryFacts
} from '../../agent-session-journal/queued-messages/journal-writer-intent'

type Context = Pick<AgentSessionTurnContext, 'journal' | 'sessionId' | 'fence'>

function originalMessage(
  context: StructuredAgentSessionMutationContext,
  ctx: Context,
  messageId: string,
  body: AgentJournalMessageItem
) {
  const record = context.deps.store.getRecord?.(ctx.sessionId)
  if (
    !isLocalBotQueue(context.deps, record) ||
    body.role !== 'user' ||
    body.from ||
    body.origin ||
    body.command ||
    body.sentAs ||
    !record
  ) {
    return null
  }
  return writerScope(ctx.journal, messageId, record)
}

export async function initialBotRetryFacts(
  context: StructuredAgentSessionMutationContext,
  ctx: Context,
  messageId: string,
  body: AgentJournalMessageItem
): Promise<WriterRetryFacts | undefined> {
  const key = originalMessage(context, ctx, messageId, body)
  if (!key) {
    return
  }
  const captured = await captureAttachmentEvidence(key, body)
  if (!isDeepStrictEqual(key, originalMessage(context, ctx, messageId, body))) {
    refuseAttachmentRetry()
  }
  return { writerTarget: writerTarget(key), ...(captured && { attachmentEvidence: captured }) }
}

async function readCheck(journal: SqlAgentSessionJournal, query: AttachmentLookup) {
  const result = await journal.reads.queue({
    kind: 'attachment-check',
    query,
    facts: journal.queuedMessages.facts()
  })
  if (result.kind !== 'attachment-check') {
    throw new Error('Unexpected attachment check result')
  }
  if (result.refusal) {
    throw new AgentSessionRefusalError(result.refusal)
  }
  return result.check
}

export async function prepareAttachmentEdit(
  context: StructuredAgentSessionMutationContext,
  ctx: Context,
  messageId: string,
  previous: AgentJournalMessageItem,
  body: AgentJournalMessageItem
): Promise<AttachmentEdit | undefined> {
  const key = originalMessage(context, ctx, messageId, previous)
  if (!key) {
    return
  }
  const root = agentSessionAttachmentStoreRoot(key.stateDirectory)
  const oldRefs = managedMessageAttachments(root, previous)
  const refs = managedMessageAttachments(root, body)
  if (!refs) {
    refuseAttachmentRetry()
  }
  if (isDeepStrictEqual(oldRefs, refs)) {
    return
  }
  const check = await readCheck(ctx.journal, { mode: 'edit', messageId })
  if (!check || !isDeepStrictEqual(check.card.body, previous)) {
    refuseAttachmentRetry()
  }
  const { expected } = check
  if (!refs.length) {
    return { expected }
  }
  const old = expected.evidence
  // An invalid suffix must not turn an existing upload into a new one.
  const retained = agentSessionAttachmentReferences(root, previous)
  const fresh = await captureAttachmentEvidence(
    key,
    body,
    isAttachmentEvidence(old) ? old.salt : undefined
  )
  if (!fresh) {
    refuseAttachmentRetry()
  }
  for (const file of fresh.files) {
    if (
      retained.has(file.uploadId) &&
      (!isAttachmentEvidence(old) || !old.files.some((entry) => isDeepStrictEqual(entry, file)))
    ) {
      refuseAttachmentRetry()
    }
  }
  return { expected, replacement: fresh }
}

export async function prepareAttachmentRetry(
  context: StructuredAgentSessionMutationContext,
  ctx: Context,
  row: QueuedMessageRow,
  revision?: string
): Promise<AttachmentSnapshot | undefined> {
  if (!isWriterConflictCard(row)) {
    return
  }
  const key = originalMessage(context, ctx, row.messageId, row.body)
  if (!key) {
    refuseAttachmentRetry()
  }
  const check = await readCheck(ctx.journal, {
    mode: 'retry',
    messageId: row.messageId,
    identity: ctx.journal.identity,
    fence: ctx.fence,
    now: context.now()
  })
  if (
    !check ||
    check.expected.fingerprint !== row.fingerprint ||
    check.expected.position !== row.position ||
    check.expected.epoch !== key.epoch ||
    check.expected.contextEpoch !== key.contextEpoch
  ) {
    refuseAttachmentRetry()
  }
  await verifyRetryIntent(context, key, check, revision)
  const refs = managedMessageAttachments(
    agentSessionAttachmentStoreRoot(key.stateDirectory),
    row.body
  )
  if (!refs) {
    refuseAttachmentRetry()
  }
  if (refs.length) {
    if (!(await matchesAttachmentEvidence(key, row.body, check.expected.evidence))) {
      refuseAttachmentRetry()
    }
    await verifyRetryIntent(context, key, check, revision)
  }
  const record = context.deps.store.getRecord(ctx.sessionId)
  if (
    record?.lease.runtimeFence !== ctx.fence ||
    !isDeepStrictEqual(key, originalMessage(context, ctx, row.messageId, row.body))
  ) {
    refuseAttachmentRetry()
  }
  return check.expected
}

function notAdmitted(
  kind: 'attachmentInvalid' | 'accountSwitchInProgress' = 'attachmentInvalid'
): never {
  throw new StructuredAgentSessionInputNotAdmitted({
    state: 'rejected',
    ...agentSessionFailureWords(agentSessionFailureFact(kind, { neverReachedAgent: true }), {
      surface: 'rejection'
    })
  })
}

// Read the consumed card again after a child restart, before handover and at final enqueue.
export function attachmentHandover(
  journal: SqlAgentSessionJournal,
  send: AgentJournalSubmission,
  record: () => AgentSessionRecord | null
) {
  const messageId = send.queuedMessageId
  if (!messageId || send.origin !== 'client' || journal.identity.agent !== 'codex') {
    return
  }
  let guarded: boolean | undefined
  return async (signal?: AbortSignal) => {
    if (guarded === false) {
      return
    }
    const check = await readCheck(journal, {
      mode: 'handover',
      messageId,
      submissionId: send.clientMessageId
    }).catch((error: unknown) => {
      if (error instanceof AgentSessionRefusalError) {
        notAdmitted()
      }
      throw error
    })
    if (!check) {
      if (guarded) {
        notAdmitted()
      }
      guarded = false
      return
    }
    guarded = true
    const key = writerScope(journal, messageId, record())
    if (!key || !check.expected.writerTarget || writerTarget(key) !== check.expected.writerTarget) {
      notAdmitted('accountSwitchInProgress')
    }
    if (
      check.expected.fingerprint !== send.payloadFingerprint ||
      check.expected.contextEpoch !== key.contextEpoch ||
      check.expected.epoch !== key.epoch
    ) {
      notAdmitted()
    }
    const refs = managedMessageAttachments(
      agentSessionAttachmentStoreRoot(key.stateDirectory),
      check.card.body
    )
    if (
      !refs ||
      (refs.length &&
        !(await matchesAttachmentEvidence(key, check.card.body, check.expected.evidence, signal)))
    ) {
      notAdmitted()
    }
    if (!isDeepStrictEqual(key, writerScope(journal, messageId, record()))) {
      notAdmitted('accountSwitchInProgress')
    }
  }
}
