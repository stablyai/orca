/** Snapshot distinct sender provenance and join mail to its surviving Run, Dispatch and message records. */

import { readAnswerSenderSnapshot } from '../../../../../shared/agent-session/journal/answer-sender-snapshot'
import type {
  AgentMessageSource,
  AgentMessageSender,
  OrchestrationMailNotice
} from '../../../../../shared/agent-session/journal/agent-session-message-source'
import type { MessageRow } from '../../db/orchestration-records'
import type { OrchestrationDb } from '../../db/orchestration-db'
import {
  agentMessageLineage,
  reportsToConversation,
  type Lineage
} from '../senders/agent-message-relation'
import { agentMessageSender, type SenderSnapshotResolver } from '../senders/agent-message-sender'
import { answersConversationAsk } from '../senders/conversation-ask-answer'
import { readMessageSenderDispatch } from '../../db/messages/message-sender-dispatch'
import { startOutcomeReportId } from '../../workers/turn-stops/start-outcome-report'
import type { WorkerIdentity } from '../../workers/identity/worker-identity'
import type { BotItemOwner } from '../../../../../shared/bots/bot-item-owner'

export type MailSourceMessage = Pick<
  MessageRow,
  'id' | 'from_handle' | 'run_id' | 'type' | 'payload' | 'answer_sender_snapshot' | 'created_at'
> & { thread_id?: string | null }

export type StructuredMailSourceInput = {
  db: OrchestrationDb | null
  mailboxHandle: string
  dispatchId: string | null
  batch: readonly MailSourceMessage[]
  senderSnapshot: SenderSnapshotResolver
  /** The chat reading it, so an answer to a thread ask it passed on goes back to that thread. */
  sessionId?: string
  /** Owning bot of Orca-authored item mail, read synchronously from persisted payload metadata. */
  itemOwner?: BotItemOwner | null
}

export type StructuredMailSourceResult = AgentMessageSource & {
  orchestration: OrchestrationMailNotice
}

/** Build a batch's sender source and lazy per-member singleton sources in one pass over provenance
 *  and lineage so mixed-audience checks never repeat database lookups for homogeneous batches. */
export function structuredMailBatchSource(input: StructuredMailSourceInput): {
  from: StructuredMailSourceResult
  everyMemberSource: (predicate: (source: StructuredMailSourceResult) => boolean) => boolean
} {
  type GroupEntry = {
    message: MailSourceMessage
    report: ReportFact
    recorded: WorkerIdentity | null
    batchIndex: number
  }
  const groups = new Map<string, GroupEntry[]>()
  for (const [batchIndex, message] of input.batch.entries()) {
    // A reused terminal can send for several Dispatches; each is its own sender.
    const recorded = recordedWorker(input.db, message)
    const key = JSON.stringify([
      message.from_handle,
      message.answer_sender_snapshot ?? null,
      recorded?.dispatchId ?? null
    ])
    let group = groups.get(key)
    if (!group) {
      group = []
      groups.set(key, group)
    }
    group.push({ message, report: reportFact(message), recorded, batchIndex })
  }
  const senders: AgentMessageSender[] = []
  const memberResolvers: (() => StructuredMailSourceResult)[] = []
  for (const group of groups.values()) {
    const address = group[0]!.message.from_handle
    const saved = readAnswerSenderSnapshot(group[0]!.message.answer_sender_snapshot)
    const accepted = saved?.party.address === address ? saved : undefined
    const reported = group.find(({ report }) => report.kind === 'valid')?.report
    const groupReportedId = reported?.kind === 'valid' ? reported.dispatchId : undefined
    // Orca's record of the sending Dispatch proves lineage whatever that Dispatch's state at delivery.
    const recordedDispatchId = group[0]!.recorded?.dispatchId
    const oldestCreatedAt = group.map(({ message }) => message.created_at).toSorted()[0]
    const guardedAnswer = accepted
      ? undefined
      : historicalAnswerSender(group[0]!.message, input.db, input.senderSnapshot)
    const sender =
      accepted ??
      guardedAnswer ??
      agentMessageSender(
        address,
        input.db,
        input.senderSnapshot,
        recordedDispatchId ?? groupReportedId,
        // The oldest message decides, so mail sent before a rebind never takes the new coordinator.
        oldestCreatedAt,
        group[0]!.recorded
      )
    const relations = new Map<string, Lineage | undefined>()
    const resolveLineage = (
      party: AgentMessageSender['party'],
      { message, report, recorded }: GroupEntry
    ): Lineage | undefined => {
      const startOutcome = orcaStartOutcome(message, recorded)
      // Every varying evidence field is keyed so repeated members reuse the first lookup.
      const key = JSON.stringify([
        party.address,
        party.terminalHandle,
        party.orcaSessionId,
        input.mailboxHandle,
        input.dispatchId,
        message.run_id,
        message.type,
        report,
        startOutcome ?? null
      ])
      if (!relations.has(key)) {
        relations.set(
          key,
          report.kind === 'invalid'
            ? undefined
            : agentMessageLineage({
                db: input.db,
                sender: party,
                recipient: input.mailboxHandle,
                runId: message.run_id,
                reportedDispatchId:
                  recordedDispatchId ?? (report.kind === 'valid' ? report.dispatchId : undefined),
                recipientDispatchId: input.dispatchId,
                messageType: message.type,
                ...(startOutcome ? { startOutcomeDispatchId: startOutcome } : {})
              })
        )
      }
      return relations.get(key)
    }
    const values = group.map((entry) => resolveLineage(sender.party, entry))
    const relation = values[0]?.relation
    const agreed = values.every((value) => value?.relation === relation)
    const workerReports =
      !accepted && agreed && values.every((value) => value && reportsToConversation(value))
    const askAnswerCache = new Map<number, boolean>()
    const askAnswerAt = (index: number): boolean => {
      let cached = askAnswerCache.get(index)
      if (cached === undefined) {
        cached = answersConversationAsk(input.db, group[index]!.message, input.sessionId)
        askAnswerCache.set(index, cached)
      }
      return cached
    }
    const askAnswers = workerReports || group.every((_entry, index) => askAnswerAt(index))
    senders.push({
      ...sender,
      ...((accepted?.relation ?? relation) && agreed
        ? { relation: accepted?.relation ?? relation }
        : {}),
      ...(workerReports || askAnswers ? { toConversation: true as const } : {})
    })
    const isRunAddress = address.startsWith('run:')
    const firstThreadId = group[0]!.message.thread_id ?? null
    const memberSenders = new Map<string, AgentMessageSender>()
    for (const [index, entry] of group.entries()) {
      memberResolvers[entry.batchIndex] = () => {
        const itemReportedId = entry.report.kind === 'valid' ? entry.report.dispatchId : undefined
        const sameSenderAsGroup =
          group.length === 1 ||
          Boolean(accepted) ||
          ((!isRunAddress ||
            (entry.message.created_at === oldestCreatedAt &&
              (entry.message.thread_id ?? null) === firstThreadId)) &&
            (recordedDispatchId !== undefined || itemReportedId === groupReportedId))
        let memberBase = sender
        if (!sameSenderAsGroup) {
          const senderKey = JSON.stringify([
            recordedDispatchId ?? itemReportedId ?? null,
            isRunAddress ? entry.message.created_at : null,
            isRunAddress ? (entry.message.thread_id ?? null) : null,
            isRunAddress && entry.message.thread_id ? entry.message.id : null
          ])
          let cached = memberSenders.get(senderKey)
          if (!cached) {
            cached =
              historicalAnswerSender(entry.message, input.db, input.senderSnapshot) ??
              agentMessageSender(
                address,
                input.db,
                input.senderSnapshot,
                recordedDispatchId ?? itemReportedId,
                entry.message.created_at,
                entry.recorded
              )
            memberSenders.set(senderKey, cached)
          }
          memberBase = cached
        }
        const memberValue =
          memberBase === sender ? values[index] : resolveLineage(memberBase.party, entry)
        const memberRelation = accepted?.relation ?? memberValue?.relation
        const memberWorkerReport =
          !accepted && Boolean(memberValue && reportsToConversation(memberValue))
        const memberToConversation = memberWorkerReport || askAnswerAt(index)
        return {
          kind: 'agent',
          senders: [
            {
              ...memberBase,
              ...(memberRelation ? { relation: memberRelation } : {}),
              ...(memberToConversation ? { toConversation: true as const } : {})
            }
          ],
          orchestration: {
            message: 'mail-notice',
            mailbox: input.mailboxHandle,
            dispatchId: input.dispatchId,
            messages: [
              {
                messageId: entry.message.id,
                runId: entry.message.run_id,
                from: entry.message.from_handle
              }
            ],
            ...(input.itemOwner ? { itemOwner: input.itemOwner } : {})
          }
        }
      }
    }
  }
  const from: StructuredMailSourceResult = {
    kind: 'agent',
    senders,
    orchestration: {
      message: 'mail-notice',
      mailbox: input.mailboxHandle,
      dispatchId: input.dispatchId,
      messages: input.batch.map((message) => ({
        messageId: message.id,
        runId: message.run_id,
        from: message.from_handle
      })),
      ...(input.itemOwner ? { itemOwner: input.itemOwner } : {})
    }
  }
  return {
    from,
    everyMemberSource: (predicate) => memberResolvers.every((resolve) => predicate(resolve()))
  }
}

export function structuredMailSource(input: StructuredMailSourceInput): StructuredMailSourceResult {
  return structuredMailBatchSource(input).from
}

/** The Dispatch whose start outcome this is when Orca itself wrote it: only the runtime mints that
 *  id, and the Dispatch is the one recorded when the mail was filed, not one the mail claims. */
function orcaStartOutcome(
  message: MailSourceMessage,
  recorded: WorkerIdentity | null
): string | undefined {
  return message.type === 'escalation' &&
    recorded &&
    message.id === startOutcomeReportId(recorded.dispatchId)
    ? recorded.dispatchId
    : undefined
}

/** The worker this mail was recorded from when it was written. */
function recordedWorker(
  db: OrchestrationDb | null,
  message: MailSourceMessage
): WorkerIdentity | null {
  try {
    return db ? readMessageSenderDispatch(db, message.id) : null
  } catch {
    // Failure to resolve a label must not block delivery.
    return null
  }
}

type ReportFact = { kind: 'mail' } | { kind: 'invalid' } | { kind: 'valid'; dispatchId: string }

function reportFact(message: MailSourceMessage): ReportFact {
  if (message.type !== 'worker_done') {
    return { kind: 'mail' }
  }
  if (message.payload) {
    try {
      const payload: unknown = JSON.parse(message.payload)
      if (
        typeof payload === 'object' &&
        payload !== null &&
        'dispatchId' in payload &&
        typeof payload.dispatchId === 'string' &&
        payload.dispatchId.length > 0
      ) {
        return { kind: 'valid', dispatchId: payload.dispatchId }
      }
    } catch {
      // Invalid evidence stays unknown; delivery and the other messages remain intact.
    }
  }
  return { kind: 'invalid' }
}

/** Old answers may use today's binding only while the exact accepted answer generation still owns it. */
function historicalAnswerSender(
  message: MailSourceMessage,
  db: OrchestrationDb | null,
  snapshot: SenderSnapshotResolver
): AgentMessageSender | undefined {
  if (!db || !message.from_handle.startsWith('run:') || !message.thread_id) {
    return
  }
  const question = db.getQuestion(message.thread_id)
  const run = db.getRun(message.from_handle.slice(4))
  if (
    !question ||
    question.answer_message_id !== message.id ||
    question.run_id !== run?.id ||
    question.answered_by_generation === null ||
    question.answered_by_generation !== run.consumer_generation
  ) {
    return
  }
  return agentMessageSender(message.from_handle, db, snapshot)
}
