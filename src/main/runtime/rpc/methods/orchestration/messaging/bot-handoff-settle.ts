/** Ends handoffs a bot read and never answered once no turn looks at them any more: their turn ended
 *  while an unrelated worker ran, or while the request they were passed on for was open. Only the
 *  outcome is recorded: nobody is mailed or woken, and a later answer still counts. */

import { parseOrcaSessionAddress } from '#shared/agent-session/identity/orca-session-address'
import type { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import type { OrcaRuntimeService } from '../../../../orca-runtime'
import {
  readOpenRequestsFrom,
  readSideChatRuns
} from '../../../../../bots/runs/bot-side-chat-active-runs'
import { journalSqlReads } from '../../../../../native-chat/agent-session-journal/journal-sql-reads'
import { getStructuredAgentSessionHost } from '../../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { StructuredAgentSessionHost } from '../../../../../native-chat/agent-session-wire/host/structured-agent-session-host'
import {
  readAgentSessionRecordStore,
  resolveLineageRunningSession
} from '../../../../orchestration/addressing/session-lineage/structured-session-lineage'
import { currentRunCoordinatorOrcaSessionId } from '../../../../orchestration/db/runs/run-coordinator-orca-session'
import { botChatRests } from './bot-handoff-end'
import { botRequestRecord } from './bot-request-record'
import { chatHandles, sessionMailboxes } from './bot-status-waiting-ask'

/** Chats whose own turn end or failure is being settled: it may still mail the sender, so only it
 *  ends what that turn carried. */
const settling = new Map<string, number>()

export async function whileSettling(sessionId: string, settle: () => Promise<void>): Promise<void> {
  settling.set(sessionId, (settling.get(sessionId) ?? 0) + 1)
  try {
    await settle()
  } finally {
    const left = (settling.get(sessionId) ?? 1) - 1
    if (left > 0) {
      settling.set(sessionId, left)
    } else {
      settling.delete(sessionId)
    }
  }
}

/** The first request of the chain this one was passed on for; null when it began its own. */
function chainTop(db: OrchestrationDb, messageId: string): string | null {
  let top: string | null = null
  let above = botRequestRecord(db, messageId)?.answersRequest
  while (above !== undefined) {
    top = above
    above = botRequestRecord(db, above)?.answersRequest
  }
  return top
}

/** Whoever began the chain still waits, so each request passed on for it stays open. */
function chainWaits(db: OrchestrationDb, messageId: string): boolean {
  const top = chainTop(db, messageId)
  return (
    top !== null &&
    db.botRequests.getBotRequest(top) !== undefined &&
    db.botRequestOutcomes.getBotRequestOutcome(top) === null
  )
}

/** Ends those of these handoffs still open, once their chat rests. Synchronous after its rest check. */
function endHandoffs(
  db: OrchestrationDb,
  botId: string,
  sessionId: string,
  messageIds: readonly string[]
): void {
  const fromHandles = chatHandles(sessionId)
  const ids = fromHandles.flatMap((handle) => parseOrcaSessionAddress(handle) ?? [])
  // Also workers on a paired computer, which the rest check doesn't see.
  if (readSideChatRuns(db, ids).workers.length > 0) {
    return
  }
  for (const parentId of messageIds) {
    const message = db.inbox.getMessageById(parentId)
    if (
      // A new Home Chat may have taken it over meanwhile.
      message &&
      recipientChat(db, message.to_handle) === sessionId &&
      !chainWaits(db, parentId) &&
      !db.botRequestOutcomes.hasOpenChildBotRequest({ fromBotId: botId, fromHandles, parentId })
    ) {
      db.botRequestOutcomes.recordBotRequestOutcome(parentId, 'unanswered')
    }
  }
}

/** A bot chat's turn ended well: ends handoffs it read in earlier turns, which this one doesn't carry. */
export async function settleReadHandoffsTo(
  db: OrchestrationDb,
  botId: string,
  turn: {
    sessionId: string
    turnId: string
    reads: Parameters<typeof botChatRests>[1]['reads']
    requestIds: readonly string[]
    turnMailIds: ReadonlySet<string>
  }
): Promise<void> {
  const { sessionId, turnId, reads, requestIds, turnMailIds } = turn
  const mailboxes = sessionMailboxes(db, chatHandles(sessionId))
  const left = db.botRequestOutcomes.listOpenBotHandoffs(botId).flatMap(({ message }) =>
    message.read === 1 &&
    mailboxes.includes(message.to_handle) &&
    // The turn's own end tells the sender of the ones it carries, but skips those passed on.
    (!requestIds.includes(message.id) || chainTop(db, message.id) !== null) &&
    // A paired computer keeps its own copy, which only a notice ends.
    !db.peerMail.getPeerMailMessage(message.id) &&
    !chainWaits(db, message.id)
      ? [message.id]
      : []
  )
  if (left.length === 0) {
    return
  }
  const ownMailIds = new Set([...turnMailIds, ...requestIds, ...left])
  if (await botChatRests(db, { sessionId, turnId, reads, ownMailIds, inheritsRuns: true })) {
    endHandoffs(db, botId, sessionId, left)
  }
}

/** The live chat a handoff was mailed to, through its Run or /clear; null when it can't be told. */
function recipientChat(db: OrchestrationDb, toHandle: string): string | null {
  const run = toHandle.startsWith('run:') ? db.runs.getRun(toHandle.slice('run:'.length)) : null
  const sessionId = run
    ? currentRunCoordinatorOrcaSessionId(run)
    : parseOrcaSessionAddress(toHandle)
  const live = sessionId
    ? resolveLineageRunningSession(readAgentSessionRecordStore(), sessionId)
    : null
  return live?.kind === 'here' ? live.sessionId : null
}

/** The chat works or waits for its person. */
function isActive(host: StructuredAgentSessionHost, sessionId: string): boolean {
  const status = host.readStatusSummary(sessionId)
  return (
    status?.status === 'working' || status?.status === 'attention' || Boolean(status?.awaitsAnswer)
  )
}

/** The chat goes on by itself after a restart or once its usage limit resets. */
async function willContinue(host: StructuredAgentSessionHost, sessionId: string): Promise<boolean> {
  return (
    Boolean(await host.deps.recoveryCapsule?.holds(sessionId)) ||
    (await host.readUsageLimitContinue(sessionId))?.state === 'scheduled'
  )
}

/** Ends the handoffs this chat sent whose chats are done with them, the ones furthest down a chain
 *  first. Run before Orca decides whether the chat still waits for an answer. */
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
  const chats = new Map<string, { botId: string; messageIds: string[] }>()
  for (const { id } of readOpenRequestsFrom(db, sessionMailboxes(db, chatHandles(sessionId)))) {
    const request = db.botRequests.getBotRequest(id)
    const message = db.inbox.getMessageById(id)
    if (request?.purpose !== 'handoff' || message?.read !== 1 || chainWaits(db, id)) {
      continue
    }
    const chat = recipientChat(db, message.to_handle)
    if (chat) {
      const entry = chats.get(chat) ?? { botId: request.to_bot_id, messageIds: [] }
      entry.messageIds.push(id)
      chats.set(chat, entry)
    }
  }
  for (const [chat, { botId, messageIds }] of chats) {
    try {
      await settleReadHandoffsFrom(runtime, chat, seen)
      if (await willContinue(host, chat)) {
        continue
      }
      const reads = host.hasSession(chat)
        ? await host.journalReads(chat)
        : journalSqlReads(host.deps.journalDatabase.readers, chat)
      const ownMailIds = new Set(messageIds)
      const rests = await botChatRests(db, {
        sessionId: chat,
        reads,
        ownMailIds,
        inheritsRuns: true
      })
      if (rests && !settling.has(chat) && !isActive(host, chat)) {
        endHandoffs(db, botId, chat, messageIds)
      }
    } catch (error) {
      console.warn('[bots] could not check a handoff that was read', error)
    }
  }
}
