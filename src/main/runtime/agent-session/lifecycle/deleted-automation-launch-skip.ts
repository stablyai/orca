import type { Automation } from '#shared/automations/automation-definition'
import { USER_MESSAGE_SOURCE } from '#shared/agent-session/journal/agent-session-message-source'
import type { AgentJournalMessageItem } from '#shared/agent-session/journal/agent-session-journal-types'
import { journalSqlReads } from '../../../native-chat/agent-session-journal/journal-sql-reads'
import { journalDomainAdmittedPersonal } from '../../../native-chat/agent-session-journal/queued-messages/queued-message-table'
import type { JournalSqlReaderPool } from '../../../native-chat/agent-session-journal/journal-sql-reader-pool'
import { createChatOrcaSessionIdResolver } from '../../orchestration/addressing/session-lineage/canonical-orca-session-id'
import { conversationRecordReader } from '../../orchestration/addressing/session-lineage/structured-session-lineage'
import type { OrchestrationDb } from '../../orchestration/db/orchestration-db'
import type { AgentSessionRecordStore } from '../records/agent-session-record-store'

type QueuedCard = { unattended?: boolean; body?: AgentJournalMessageItem }

export type DeletedAutomationLaunchSkipDeps = {
  store: AgentSessionRecordStore
  readers: Pick<JournalSqlReaderPool, 'point'>
  /** Resolves receipt-only access, lazily loading the database code when its file exists. */
  getOrchestrationDb: () => Promise<OrchestrationDb | null>
  listAutomations: () => readonly Automation[] | null | undefined
}

const isPersonalCard = (card: QueuedCard): boolean =>
  journalDomainAdmittedPersonal(card) || card.body?.typedBy !== undefined

/** Whether a person wrote in the chat, including text still waiting in its queue. */
async function hasPersonWritten(
  readers: Pick<JournalSqlReaderPool, 'point'>,
  sessionId: string
): Promise<boolean> {
  const reads = journalSqlReads(readers, sessionId)
  const [personAcceptedAt, queue, unsettled] = await Promise.all([
    reads.latestPersonAcceptedAt(),
    reads.queue({ kind: 'list', facts: { reopenFloor: null } }),
    reads.input({ kind: 'unsettled-submissions' })
  ])
  if (personAcceptedAt !== null) {
    return true
  }
  if (queue.kind !== 'list' || queue.cards.some(isPersonalCard)) {
    return true
  }
  for (const send of unsettled.submissions) {
    if (
      send.source?.kind === USER_MESSAGE_SOURCE.kind ||
      (send.source === undefined && send.origin === 'client')
    ) {
      return true
    }
    if (send.queuedMessageId !== undefined) {
      const card = await reads.queue({
        kind: 'get',
        messageId: send.queuedMessageId,
        facts: { reopenFloor: null }
      })
      if (card.kind !== 'get' || (card.card !== null && isPersonalCard(card.card))) {
        return true
      }
    }
  }
  // An edited unattended card leaves the live queue on acceptance but keeps admitted_personal false
  // and typedBy on its accepted send.
  const accepted = await reads.input({ kind: 'accepted-submissions' })
  const acceptedQueuedIds = accepted.submissions.flatMap((submission) =>
    submission.dispatchState === 'accepted' && submission.queuedMessageId !== undefined
      ? [submission.clientMessageId]
      : []
  )
  if (acceptedQueuedIds.length === 0) {
    return false
  }
  const acceptedItems = await reads.historySourceItems(acceptedQueuedIds)
  return acceptedItems.some(
    (item) => item.body.kind === 'message' && item.body.typedBy !== undefined
  )
}

/** Startup's automatic restart continuation skips chats only a deleted automation started and nobody has written in. */
export function createDeletedAutomationLaunchSkip(
  deps: DeletedAutomationLaunchSkipDeps
): (sessionId: string) => Promise<boolean> {
  const rootOf = createChatOrcaSessionIdResolver(conversationRecordReader(deps.store))
  return async (sessionId) => {
    try {
      const root = rootOf(sessionId)
      const automationId =
        deps.store.getRecord(root)?.automationId ??
        (await deps.getOrchestrationDb())?.botConversationActsFor.getBotConversationActsFor(root)
          ?.automationId
      if (!automationId) {
        return false
      }
      const automations = deps.listAutomations()
      if (automations == null) {
        return false
      }
      if (
        automations.some(
          (entry) =>
            entry.id === automationId ||
            entry.bot?.chat?.sessionId === sessionId ||
            entry.bot?.chat?.sessionId === root
        )
      ) {
        return false
      }
      if (await hasPersonWritten(deps.readers, sessionId)) {
        return false
      }
      if (root !== sessionId && (await hasPersonWritten(deps.readers, root))) {
        return false
      }
      return true
    } catch {
      return false
    }
  }
}
