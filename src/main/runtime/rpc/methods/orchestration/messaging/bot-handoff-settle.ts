/** Ends handoffs a bot read and never answered that no turn looks at any more: their turn ended while
 *  an unrelated worker ran, or while the request they were passed on for was open. They end as at a
 *  turn's end: only a chat linked to a chat app is mailed. A later answer still counts. */

import { parseOrcaSessionAddress } from '#shared/agent-session/identity/orca-session-address'
import { structuredAgentSessionAwaitsAnswer } from '#shared/agent-session/view/structured-agent-session-async-questions'
import {
  readOpenRequestsFrom,
  readSideChatRuns
} from '../../../../../bots/runs/bot-side-chat-active-runs'
import { journalSqlReads } from '../../../../../native-chat/agent-session-journal/journal-sql-reads'
import type { StructuredAgentSessionHost } from '../../../../../native-chat/agent-session-wire/host/structured-agent-session-host'
import { getStructuredAgentSessionHost } from '../../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { OrcaRuntimeService } from '../../../../orca-runtime'
import {
  readAgentSessionRecordStore,
  resolveLineageRunningSession
} from '../../../../orchestration/addressing/session-lineage/structured-session-lineage'
import type { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import { currentRunCoordinatorOrcaSessionId } from '../../../../orchestration/db/runs/run-coordinator-orca-session'
import { hasPendingFollowUpMail } from '../../../../orchestration/mailbox/questions/question-reconcile'
import { botChatWorking } from './bot-handoff-end'
import { botRequestRecord } from './bot-request-record'
import { tellSender } from './bot-request-sender-notice'
import { chatHandles, sessionMailboxes } from './bot-status-waiting-ask'

/** Chats whose own turn end or failure is being settled: it may still have to mail the sender. */
const settling = new Set<{ sessionId: string }>()

export async function whileSettling(sessionId: string, settle: () => Promise<void>): Promise<void> {
  const held = { sessionId }
  settling.add(held)
  try {
    await settle()
  } finally {
    settling.delete(held)
  }
}

/** Whether whoever began the chain a request was passed on in still waits; it stays open for them. */
function chainWaits(db: OrchestrationDb, messageId: string): boolean {
  const above = botRequestRecord(db, messageId)?.answersRequest
  if (above === undefined) {
    return false
  }
  return botRequestRecord(db, above)?.answersRequest === undefined
    ? db.botRequests.getBotRequest(above) !== undefined &&
        db.botRequestOutcomes.getBotRequestOutcome(above) === null
    : chainWaits(db, above)
}

/** The chat a handoff was mailed to as it runs now, through its Run or /clear; null if it can't be told. */
function recipientChat(db: OrchestrationDb, messageId: string) {
  const to = db.inbox.getMessageById(messageId)?.to_handle ?? ''
  const run = to.startsWith('run:') ? db.runs.getRun(to.slice('run:'.length)) : null
  const sessionId = run ? currentRunCoordinatorOrcaSessionId(run) : parseOrcaSessionAddress(to)
  const live = sessionId && resolveLineageRunningSession(readAgentSessionRecordStore(), sessionId)
  return live && live.kind === 'here' ? live : null
}

/** Its saved chat, loaded or not, is idle, asks its person nothing, won't go on by itself, and its
 *  latest request didn't fail: that failure's own path tells the sender why. */
async function restsInJournal(
  host: StructuredAgentSessionHost,
  { sessionId, record }: NonNullable<ReturnType<typeof recipientChat>>
): Promise<boolean> {
  if (
    (await host.deps.recoveryCapsule?.holds(sessionId)) ||
    (await host.readUsageLimitContinue(sessionId))?.state === 'scheduled'
  ) {
    return false
  }
  const { readers } = host.deps.journalDatabase
  const reads = journalSqlReads(readers, sessionId)
  const { summary } = await reads.statusState(record.currentFence)
  // Codex starts the next turn of an active goal itself; a chat that isn't running starts none.
  if (
    record.provider === 'codex' &&
    host.readStatusSummary(sessionId)?.hostExecutionOwned &&
    (await reads.threadGoalSource()).goal?.status === 'active'
  ) {
    return false
  }
  return (
    summary.status === 'idle' &&
    summary.turnOutcome !== 'failure' &&
    !structuredAgentSessionAwaitsAnswer(
      summary.openAsyncQuestion,
      record.asyncQuestionsSkippedThrough
    )
  )
}

/** Nothing runs for the chat or is about to wake it, read without an await right before the write. */
function restsNow(db: OrchestrationDb, host: StructuredAgentSessionHost, chat: string): boolean {
  const live = host.readStatusSummary(chat)
  const handles = chatHandles(chat)
  const ids = handles.flatMap((handle) => parseOrcaSessionAddress(handle) ?? [])
  return (
    (live?.status ?? 'idle') === 'idle' &&
    !live?.awaitsAnswer &&
    live?.usageLimitContinue?.state !== 'scheduled' &&
    !host.hasChildWorkOpen(chat) &&
    ![...settling].some(({ sessionId }) => sessionId === chat) &&
    !botChatWorking(db, chat, true) &&
    // Also workers on a paired computer.
    readSideChatRuns(db, ids).workers.length === 0 &&
    db.structuredMailSends.getStructuredMailSendMailboxesForSession(chat).length === 0 &&
    !hasPendingFollowUpMail(db, sessionMailboxes(db, handles), [])
  )
}

/** Ends the handoffs this chat sent whose chats are done with them, the ones furthest down a chain
 *  first. Run once a chat could close but for a request it sent. */
export async function settleReadHandoffsFrom(
  runtime: OrcaRuntimeService,
  sessionId: string,
  seen = new Set<string>()
): Promise<void> {
  const host = getStructuredAgentSessionHost()
  const db = runtime.parts.orchestration.getExistingOrchestrationDb()
  if (!host || !db || seen.has(sessionId)) {
    return
  }
  seen.add(sessionId)
  for (const { id } of readOpenRequestsFrom(db, sessionMailboxes(db, chatHandles(sessionId)))) {
    const request = db.botRequests.getBotRequest(id)
    const message = db.inbox.getMessageById(id)
    const chat = recipientChat(db, id)
    if (request?.purpose !== 'handoff' || message?.read !== 1 || !chat) {
      continue
    }
    try {
      await settleReadHandoffsFrom(runtime, chat.sessionId, seen)
      if (
        (await restsInJournal(host, chat)) &&
        restsNow(db, host, chat.sessionId) &&
        // A new Home Chat may have taken it over meanwhile.
        recipientChat(db, id)?.sessionId === chat.sessionId &&
        !chainWaits(db, id) &&
        !db.botRequestOutcomes.hasOpenChildBotRequest({
          fromBotId: request.to_bot_id,
          fromHandles: chatHandles(chat.sessionId),
          parentId: id
        })
      ) {
        tellSender(runtime, db, message, 'unanswered', 'ended')
      }
    } catch (error) {
      console.warn('[bots] could not check a handoff that was read', error)
    }
  }
}
