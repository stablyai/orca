/** Snapshot distinct sender provenance and join mail to its surviving Run, Dispatch and message records. */

import { readAnswerSenderSnapshot } from '../../../../../shared/agent-session/journal/answer-sender-snapshot'
import type {
  AgentMessageSource,
  AgentMessageSender,
  OrchestrationMailNotice
} from '../../../../../shared/agent-session/journal/agent-session-message-source'
import type { OrchestrationDb } from '../../db/orchestration-db'
import {
  agentMessageLineage,
  reportsToConversation,
  type Lineage
} from '../senders/agent-message-relation'
import { agentMessageSender, type SenderSnapshotResolver } from '../senders/agent-message-sender'
import { answersConversationAsk } from '../senders/conversation-ask-answer'
import { exposeUtcTimestamp } from '../../db/utc-timestamp'
import type { WorkerIdentity } from '../../workers/identity/worker-identity'
import type { BotItemOwner } from '../../../../../shared/bots/items/bot-item-owner'
import { structuredMailReplyExpectation } from './structured-mail-reply-expectation'
import {
  createRunSenderCache,
  mailNoticeMessage,
  orcaStartOutcome,
  recordedWorker,
  reportFact,
  type MailSourceMessage,
  type ReportFact,
  type StructuredMailProvenanceCache
} from './structured-mail-sender-evidence'
import { sharedAddressSenderIndexes } from './structured-mail-sender-index'

export type { MailSourceMessage, StructuredMailProvenanceCache }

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
  /** Invocation-scoped cache of immutable sender-dispatch provenance across split retries. */
  provenanceCache?: StructuredMailProvenanceCache
}

export type StructuredMailSourceResult = AgentMessageSource & {
  orchestration: OrchestrationMailNotice
}

/** Build a batch's sender source and lazy per-member singleton sources in one pass over provenance
 *  and lineage so mixed-audience checks never repeat database lookups for homogeneous batches. */
export function structuredMailBatchSource(input: StructuredMailSourceInput): {
  from: StructuredMailSourceResult
  everyMemberSource: (predicate: (source: StructuredMailSourceResult) => boolean) => boolean
  memberSources: () => Map<string, StructuredMailSourceResult>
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
    const recorded = recordedWorker(input.db, message, input.provenanceCache)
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
  // One such message keeps the whole card's reply check, though isConversationReport needs them all.
  let someToConversation = false
  for (const group of groups.values()) {
    const address = group[0]!.message.from_handle
    const saved = readAnswerSenderSnapshot(group[0]!.message.answer_sender_snapshot)
    const accepted = saved?.party.address === address ? saved : undefined
    const reported = group.find(({ report }) => report.kind === 'valid')?.report
    const groupReportedId = reported?.kind === 'valid' ? reported.dispatchId : undefined
    // Orca's record of the sending Dispatch proves lineage whatever that Dispatch's state at delivery.
    const recordedDispatchId = group[0]!.recorded?.dispatchId
    const oldestCreatedAt = group.map(({ message }) => message.created_at).toSorted()[0]
    const runCache = createRunSenderCache({
      address,
      db: input.db,
      senderSnapshot: input.senderSnapshot
    })
    const guardedAnswer = accepted ? undefined : runCache.resolveHistoricalAnswer(group[0]!.message)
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
    const deliveryIds = workerReports
      ? values.map((value) => value?.workerDispatch?.creator_answer_delivery_id ?? null)
      : []
    const workerAnswerDeliveryId =
      deliveryIds.length > 0 &&
      deliveryIds[0] !== null &&
      deliveryIds.every((id) => id === deliveryIds[0])
        ? deliveryIds[0]
        : undefined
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
    someToConversation ||= group.some((_entry, index) => {
      const lineage = accepted ? undefined : values[index]
      const workerReport =
        input.mailboxHandle.startsWith('run:') && lineage && reportsToConversation(lineage)
      return workerReport || askAnswerAt(index)
    })
    senders.push({
      ...sender,
      ...((accepted?.relation ?? relation) && agreed
        ? { relation: accepted?.relation ?? relation }
        : {}),
      ...(workerReports || askAnswers ? { toConversation: true as const } : {}),
      ...(workerAnswerDeliveryId ? { answerDeliveryId: workerAnswerDeliveryId } : {})
    })
    const oldestUtc = oldestCreatedAt ? exposeUtcTimestamp(oldestCreatedAt) : null
    // A resolved coordinator proves oldestUtc >= run.updated_at, so any later timestamp matches.
    const oldestBoundCoordinator =
      runCache.isRunAddress &&
      !accepted &&
      !guardedAnswer &&
      (sender.party.terminalHandle !== null || sender.party.orcaSessionId !== null)
    const afterRunBinding = (createdAt: string | undefined): boolean =>
      runCache.afterRunBinding(createdAt, oldestBoundCoordinator, oldestUtc)
    const memberSenders = new Map<string, AgentMessageSender>()
    const cachedMemberSender = (
      key: string,
      reportedId: string | undefined,
      entry: GroupEntry
    ): AgentMessageSender => {
      let cached = memberSenders.get(key)
      if (!cached) {
        cached = agentMessageSender(
          address,
          input.db,
          input.senderSnapshot,
          reportedId,
          entry.message.created_at,
          entry.recorded
        )
        memberSenders.set(key, cached)
      }
      return cached
    }
    for (const [index, entry] of group.entries()) {
      memberResolvers[entry.batchIndex] = () => {
        const itemReportedId = entry.report.kind === 'valid' ? entry.report.dispatchId : undefined
        const sameReportedId =
          recordedDispatchId !== undefined || itemReportedId === groupReportedId
        let memberBase = sender
        if (group.length > 1 && !accepted) {
          if (runCache.isRunAddress) {
            const memberGuarded =
              index === 0 ? guardedAnswer : runCache.resolveHistoricalAnswer(entry.message)
            if (memberGuarded) {
              memberBase = memberGuarded
            } else {
              const entryAfter = afterRunBinding(entry.message.created_at)
              const reuseGroup =
                !guardedAnswer && sameReportedId && entryAfter === afterRunBinding(oldestCreatedAt)
              if (!reuseGroup) {
                const reportedId = recordedDispatchId ?? itemReportedId
                memberBase = cachedMemberSender(
                  JSON.stringify([reportedId ?? null, entryAfter]),
                  reportedId,
                  entry
                )
              }
            }
          } else if (!sameReportedId) {
            memberBase = cachedMemberSender(
              JSON.stringify([itemReportedId ?? null]),
              itemReportedId,
              entry
            )
          }
        }
        const memberValue =
          memberBase === sender ? values[index] : resolveLineage(memberBase.party, entry)
        const memberRelation = accepted?.relation ?? memberValue?.relation
        const memberWorkerReport =
          !accepted && Boolean(memberValue && reportsToConversation(memberValue))
        const memberAnswerDeliveryId = memberWorkerReport
          ? (memberValue?.workerDispatch?.creator_answer_delivery_id ?? undefined)
          : undefined
        const memberToConversation = memberWorkerReport || askAnswerAt(index)
        return {
          kind: 'agent',
          senders: [
            {
              ...memberBase,
              ...(memberRelation ? { relation: memberRelation } : {}),
              ...(memberToConversation ? { toConversation: true as const } : {}),
              ...(memberAnswerDeliveryId ? { answerDeliveryId: memberAnswerDeliveryId } : {})
            }
          ],
          orchestration: {
            message: 'mail-notice',
            mailbox: input.mailboxHandle,
            dispatchId: input.dispatchId,
            messages: [mailNoticeMessage(entry.message)],
            ...(input.itemOwner ? { itemOwner: input.itemOwner } : {}),
            ...structuredMailReplyExpectation([entry.message], input.sessionId)
          }
        }
      }
    }
  }
  const senderIndexes = sharedAddressSenderIndexes([...groups.values()])
  const from: StructuredMailSourceResult = {
    kind: 'agent',
    senders,
    orchestration: {
      message: 'mail-notice',
      mailbox: input.mailboxHandle,
      dispatchId: input.dispatchId,
      messages: input.batch.map((message, batchIndex) => ({
        ...mailNoticeMessage(message),
        ...senderIndexes.get(batchIndex)
      })),
      ...(input.itemOwner ? { itemOwner: input.itemOwner } : {}),
      ...(someToConversation ? {} : structuredMailReplyExpectation(input.batch, input.sessionId))
    }
  }
  const resolvedMembers: (StructuredMailSourceResult | undefined)[] = []
  const memberSourceAt = (index: number): StructuredMailSourceResult => {
    let resolved = resolvedMembers[index]
    if (!resolved) {
      resolved = memberResolvers[index]!()
      resolvedMembers[index] = resolved
    }
    return resolved
  }
  return {
    from,
    everyMemberSource: (predicate) =>
      input.batch.every((_message, index) => predicate(memberSourceAt(index))),
    memberSources: () =>
      new Map(input.batch.map((message, index) => [message.id, memberSourceAt(index)]))
  }
}

export function structuredMailSource(input: StructuredMailSourceInput): StructuredMailSourceResult {
  return structuredMailBatchSource(input).from
}
