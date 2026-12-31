import type { OrcaRuntimeService } from '../../../../orca-runtime'
import type { CachedAudienceEntry } from '../../../../orchestration/db/messages/audience-bucket'
import type { MailQueuePosition } from '../../../../orchestration/db/messages/message-priority-order'
import {
  insertAudienceCacheEntries,
  type RunMailboxAudienceCache
} from '../../../../orchestration/db/messages/run-mailbox-audience-cache'
import type { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import {
  structuredMailBatchSource,
  type MailSourceMessage,
  type StructuredMailProvenanceCache
} from '../../../../orchestration/mailbox/structured-mail/structured-mail-source'
import type { RuntimeOrchestrationSenderNames } from '../../../../orchestration/mailbox/senders/runtime-orchestration-sender-names'
import { runtimeChatHost } from '../../../../../external-conversations/external-conversation-chat'
import { isConversationReport } from '../../../../../external-conversations/external-conversation-turn-opener'
import { conversationMailReadAudience } from '../../../../../external-conversations/external-conversation-turn-state'

export type CheckMailAudience = 'conversation' | 'orca'

export type AudienceMetaRow = MailSourceMessage & MailQueuePosition

// Lightweight metadata columns only: never copy `body` or `subject` while classifying audience.
export const AUDIENCE_META_COLUMNS =
  'id, sequence, priority, from_handle, run_id, type, payload, answer_sender_snapshot, created_at, thread_id, reply_to'

/** Audience scope for unread mail checks from a chat bound to an external conversation; null when
 *  no audience split applies (unbound chats, terminal agents, or a bot's shared Chat in an Orca turn). */
export function resolveCheckMailAudience(
  runtime: OrcaRuntimeService,
  sessionId: string | undefined
): CheckMailAudience | null {
  if (!sessionId) {
    return null
  }
  const seam = runtime.parts.bots.getExternalConversationSeam()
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

type AudienceMailbox = {
  db: OrchestrationDb
  mailboxHandle: string
  sessionId: string
  senderSnapshot: ReturnType<RuntimeOrchestrationSenderNames['snapshotReader']>
  provenanceCache: StructuredMailProvenanceCache
}

export function classifyAudienceBatch(
  args: AudienceMailbox & { messages: readonly MailSourceMessage[] }
): Map<string, boolean> {
  const result = new Map<string, boolean>()
  if (args.messages.length === 0) {
    return result
  }
  const batchSource = structuredMailBatchSource({
    db: args.db,
    mailboxHandle: args.mailboxHandle,
    dispatchId: null,
    batch: args.messages,
    senderSnapshot: args.senderSnapshot,
    sessionId: args.sessionId,
    provenanceCache: args.provenanceCache
  })
  const sources = batchSource.memberSources()
  for (const message of args.messages) {
    const from = sources.get(message.id)
    result.set(
      message.id,
      from ? isConversationReport({ kind: 'message', role: 'user', blocks: [], from }) : false
    )
  }
  return result
}

/** Adds rows the cache has not seen to the bucket of the audience that reads them. */
export function cacheAudienceRows(
  mailbox: AudienceMailbox,
  cache: RunMailboxAudienceCache,
  rows: readonly AudienceMetaRow[]
): void {
  const unseen = rows.filter(
    (row) => !cache.conversation.entries.has(row.id) && !cache.orca.entries.has(row.id)
  )
  const classified = classifyAudienceBatch({ ...mailbox, messages: unseen })
  const conversation: CachedAudienceEntry[] = []
  const orca: CachedAudienceEntry[] = []
  for (const { id, sequence, priority, type } of unseen) {
    ;(classified.get(id) ? conversation : orca).push({ id, sequence, priority, type })
  }
  insertAudienceCacheEntries(mailbox.db, cache, cache.conversation, conversation)
  insertAudienceCacheEntries(mailbox.db, cache, cache.orca, orca)
}
