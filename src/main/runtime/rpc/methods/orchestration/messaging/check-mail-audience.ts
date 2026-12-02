import type { OrcaRuntimeService } from '../../../../orca-runtime'
import type { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import type { MessageRow, MessageType } from '../../../../orchestration/db/orchestration-records'
import { exposeMessageListTimestamps } from '../../../../orchestration/db/utc-timestamp'
import { ORCHESTRATION_DELIVERY_BATCH_LIMIT } from '../../../../orchestration/db/messages/mailbox-routing-page'
import {
  structuredMailBatchSource,
  type StructuredMailProvenanceCache
} from '../../../../orchestration/mailbox/structured-mail/structured-mail-source'
import { runtimeChatHost } from '../../../../../external-conversations/external-conversation-chat'
import { isConversationReport } from '../../../../../external-conversations/external-conversation-turn-opener'
import { conversationMailReadAudience } from '../../../../../external-conversations/external-conversation-turn-state'

export type CheckMailAudience = 'conversation' | 'orca'

/** Audience scope for unread mail checks from a chat bound to an external conversation; null when
 *  no audience split applies (unbound chats, terminal agents, or a bot's shared Chat in an Orca turn). */
export function resolveCheckMailAudience(
  runtime: OrcaRuntimeService,
  sessionId: string | undefined
): CheckMailAudience | null {
  if (!sessionId) {
    return null
  }
  const seam = runtime.getExternalConversationSeam()
  if (!seam) {
    return null
  }
  const chats = runtimeChatHost(runtime)
  return conversationMailReadAudience(
    seam.linkForSession(sessionId),
    seam.conversationTurn(chats, sessionId),
    chats.current()?.publishedWork(sessionId)?.activeTurnOpener ?? null
  )
}

/** Reuse structured mail provenance classification so `check` only exposes messages whose audience
 *  matches the calling turn, keeping cross-audience siblings unread for their own turns. */
export function createCheckMailAudienceFilter(args: {
  runtime: OrcaRuntimeService
  db: OrchestrationDb
  mailboxHandle: string
  sessionId: string
  audience: CheckMailAudience
}): (messages: readonly MessageRow[]) => MessageRow[] {
  const provenanceCache: StructuredMailProvenanceCache = new Map()
  const senderSnapshot = args.runtime.orchestrationSenderNames.snapshotReader()
  const wantConversation = args.audience === 'conversation'
  return (messages) => {
    if (messages.length === 0) {
      return []
    }
    const batchSource = structuredMailBatchSource({
      db: args.db,
      mailboxHandle: args.mailboxHandle,
      dispatchId: null,
      batch: messages,
      senderSnapshot,
      sessionId: args.sessionId,
      provenanceCache
    })
    const sources = batchSource.memberSources()
    return messages.filter((message) => {
      const from = sources.get(message.id)
      const isReport = from
        ? isConversationReport({ kind: 'message', role: 'user', blocks: [], from })
        : false
      return isReport === wantConversation
    })
  }
}

/** Scan unread Run mailbox rows in sequence order until `limit` audience-matching messages are found. */
export function readFilteredUnreadRunMailbox(
  db: OrchestrationDb,
  runId: string,
  limit: number,
  typeFilter: MessageType[] | undefined,
  filterMessages: (messages: readonly MessageRow[]) => MessageRow[]
): MessageRow[] {
  const mailboxHandle = `run:${runId}`
  const selected: MessageRow[] = []
  let afterSequence = -1
  const typeClause = typeFilter?.length
    ? `AND type IN (${typeFilter.map(() => '?').join(',')})`
    : ''
  const stmt = db.db.prepare(
    `SELECT * FROM messages
     WHERE run_id = ? AND to_handle = ? AND read = 0
       AND delivery_contract = 'current_delivery'
       ${typeClause}
       AND sequence > ?
     ORDER BY sequence ASC LIMIT ?`
  )
  const typeArgs = typeFilter?.length ? typeFilter : []
  while (selected.length < limit) {
    const page = stmt.all(
      runId,
      mailboxHandle,
      ...typeArgs,
      afterSequence,
      ORCHESTRATION_DELIVERY_BATCH_LIMIT
    ) as MessageRow[]
    if (page.length === 0) {
      break
    }
    afterSequence = page.at(-1)!.sequence
    for (const message of filterMessages(page)) {
      selected.push(message)
      if (selected.length >= limit) {
        break
      }
    }
    if (page.length < ORCHESTRATION_DELIVERY_BATCH_LIMIT) {
      break
    }
  }
  return exposeMessageListTimestamps(selected)
}
