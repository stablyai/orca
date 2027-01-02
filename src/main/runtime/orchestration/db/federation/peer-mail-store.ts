import type Database from '../../../../sqlite/sync-database'
import type { BotRequestPerson } from '#shared/bots/access/bot-acts-for'
import type { MessageRow } from '../orchestration-records'
import type { MessageInsert } from '../messages/message-insert'
import { OrchestrationError } from '../../orchestration-error'
import { generateId } from '../generated-id'
import type { OrchestrationDb } from '../orchestration-db'
import { NOT_CLIENT_ENVIRONMENT_SQL } from '../../federation/client-asks/client-ask-environment'
import { everyColumnOf } from '../row-column-lists'

const PEER_MAIL_CONVERSATION_COLUMNS = everyColumnOf<PeerMailConversationRow>()([
  'conversation_id',
  'role',
  'environment_id',
  'peer_fingerprint',
  'local_party',
  'local_pane_key',
  'created_at'
])
const PEER_MAIL_MESSAGE_COLUMNS = everyColumnOf<PeerMailMessageRow>()([
  'message_id',
  'conversation_id',
  'sender_label',
  'remote_party',
  'teammate_asker'
])

export type PeerMailConversationRow = {
  conversation_id: string
  role: 'home' | 'peer'
  environment_id: string | null
  peer_fingerprint: string
  local_party: string | null
  local_pane_key: string | null
  created_at: string
}

export type PeerMailMessageRow = {
  message_id: string
  conversation_id: string
  sender_label: string
  remote_party: string | null
  teammate_asker: string | null
}

// Every pull rereads this on each wake, and any write here is a wake. Nothing waiting is one seek of the
// unacknowledged index; otherwise each of the peer's conversations is one seek, never its history.
const pendingReplyArm = (direction: 'to_home' | 'to_worker', conversation: string): string => `
  SELECT c.conversation_id FROM peer_mail_conversations c
  WHERE EXISTS (
      SELECT 1 FROM federation_relay_items
      WHERE direction = '${direction}' AND acked_at IS NULL)
    AND c.peer_fingerprint = ?1 AND ${conversation}
    AND EXISTS (
      SELECT 1 FROM federation_relay_items i
      WHERE i.dispatch_id = c.conversation_id AND i.direction = '${direction}' AND i.acked_at IS NULL)`
const PENDING_REPLY_CONVERSATIONS_SQL = `
${pendingReplyArm('to_home', "c.role = 'peer' AND c.environment_id IS NULL")}
UNION ALL
${pendingReplyArm('to_worker', "c.role = 'home' AND c.environment_id = ?2")}
ORDER BY conversation_id`

const storedAsker = (asker: BotRequestPerson | undefined): string | null =>
  asker ? JSON.stringify(asker) : null

export class PeerMailStore {
  constructor(
    private readonly db: Database.Database,
    private readonly orchestration: OrchestrationDb
  ) {}

  /** The conversation this Orca opened for one local agent with one paired server's current pairing; reused for every send. */
  openHomePeerMailConversation(params: {
    environmentId: string
    peerFingerprint: string
    localParty: string
    localPaneKey: string | null
  }): PeerMailConversationRow {
    this.db
      .prepare(
        `INSERT INTO peer_mail_conversations (
         conversation_id, role, environment_id, peer_fingerprint, local_party, local_pane_key
       ) VALUES (?, 'home', ?, ?, ?, ?)
       ON CONFLICT(environment_id, local_party, peer_fingerprint) WHERE role = 'home'
       DO UPDATE SET local_pane_key = COALESCE(excluded.local_pane_key, local_pane_key)`
      )
      .run(
        generateId('peerconv'),
        params.environmentId,
        params.peerFingerprint,
        params.localParty,
        params.localPaneKey
      )
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: PEER_MAIL_CONVERSATION_COLUMNS names every column of PeerMailConversationRow.
    return this.db
      .prepare(
        `SELECT ${PEER_MAIL_CONVERSATION_COLUMNS} FROM peer_mail_conversations
       WHERE role = 'home' AND environment_id = ? AND local_party = ? AND peer_fingerprint = ?`
      )
      .get(
        params.environmentId,
        params.localParty,
        params.peerFingerprint
      ) as PeerMailConversationRow
  }

  getPeerMailConversation(conversationId: string): PeerMailConversationRow | undefined {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: PEER_MAIL_CONVERSATION_COLUMNS names every column of PeerMailConversationRow.
    return this.db
      .prepare(
        `SELECT ${PEER_MAIL_CONVERSATION_COLUMNS} FROM peer_mail_conversations WHERE conversation_id = ?`
      )
      .get(conversationId) as PeerMailConversationRow | undefined
  }

  listHomePeerMailEnvironments(): string[] {
    const statement = this.db.prepare(
      `SELECT DISTINCT environment_id FROM peer_mail_conversations
     WHERE role = 'home' AND environment_id IS NOT NULL AND ${NOT_CLIENT_ENVIRONMENT_SQL}`
    )
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: SELECT over this table returns exactly these columns.
    const rows = statement.all() as { environment_id: string }[]
    return rows.map((row) => row.environment_id)
  }

  /** Conversations a paired Orca opened here that hold replies it has not acknowledged yet, and, for a
   *  paired computer that takes asks (`clientEnvironmentId`), this Orca's conversations holding asks for it. */
  listPeerConversationIdsWithPendingReplies(
    peerFingerprint: string,
    clientEnvironmentId: string | null = null
  ): string[] {
    const statement = this.db.prepare(PENDING_REPLY_CONVERSATIONS_SQL)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: SELECT over this table returns exactly these columns.
    const rows = statement.all(peerFingerprint, clientEnvironmentId) as {
      conversation_id: string
    }[]
    return rows.map((row) => row.conversation_id)
  }

  getPeerMailMessage(messageId: string): PeerMailMessageRow | undefined {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: PEER_MAIL_MESSAGE_COLUMNS names every column of PeerMailMessageRow.
    return this.db
      .prepare(`SELECT ${PEER_MAIL_MESSAGE_COLUMNS} FROM peer_mail_messages WHERE message_id = ?`)
      .get(messageId) as PeerMailMessageRow | undefined
  }

  isPeerMailSenderLabel(label: string): boolean {
    return (
      this.db
        .prepare('SELECT 1 FROM peer_mail_messages WHERE sender_label = ? LIMIT 1')
        .get(label) !== undefined
    )
  }

  /** The 'peer' conversation a paired Orca opened, created on its first mail; refused for another server's. */
  private openPeerConversation(
    conversationId: string,
    peerFingerprint: string,
    // Set when the far side is a server this Orca dials: the server opened it for its agents' asks.
    environmentId: string | null = null
  ): void {
    const conversation = this.getPeerMailConversation(conversationId)
    if (
      conversation &&
      (conversation.role !== 'peer' || conversation.peer_fingerprint !== peerFingerprint)
    ) {
      throw new OrchestrationError(
        'request_mismatch',
        `Conversation ${conversationId} belongs to another server. Nothing was delivered.`,
        { effectsApplied: false }
      )
    }
    if (!conversation) {
      this.db
        .prepare(
          `INSERT INTO peer_mail_conversations (conversation_id, role, peer_fingerprint, environment_id)
         VALUES (?, 'peer', ?, ?)`
        )
        .run(conversationId, peerFingerprint, environmentId)
    }
  }

  /** Refuses, before anything is admitted, a conversation that is a coordinated Run's or another server's. */
  assertPeerMailConversation(conversationId: string, peerFingerprint: string): void {
    if (this.orchestration.peerRuns.getPeerRunForConversation(conversationId)) {
      throw new OrchestrationError(
        'request_mismatch',
        `Conversation ${conversationId} belongs to a coordinated Run. Nothing was delivered.`,
        { effectsApplied: false }
      )
    }
    const conversation = this.getPeerMailConversation(conversationId)
    if (
      conversation &&
      (conversation.role !== 'peer' || conversation.peer_fingerprint !== peerFingerprint)
    ) {
      throw new OrchestrationError(
        'request_mismatch',
        `Conversation ${conversationId} belongs to another server. Nothing was delivered.`,
        { effectsApplied: false }
      )
    }
  }

  /** Files mail a bot admitted through its own path under the conversation it came on; once per id. */
  linkPeerMailMessage(params: {
    conversationId: string
    peerFingerprint: string
    messageId: string
    senderLabel: string
    environmentId?: string
    teammateAsker?: BotRequestPerson
  }): void {
    this.openPeerConversation(params.conversationId, params.peerFingerprint, params.environmentId)
    this.db
      .prepare(
        `INSERT OR IGNORE INTO peer_mail_messages (message_id, conversation_id, sender_label, remote_party, teammate_asker)
       VALUES (?, ?, ?, NULL, ?)`
      )
      .run(
        params.messageId,
        params.conversationId,
        params.senderLabel,
        storedAsker(params.teammateAsker)
      )
  }

  /** Stores mail that crossed from a paired Orca once; a replayed id is a duplicate, even after a reset removed its row. */
  insertPeerMailMessage(params: {
    conversationId: string
    /** Only a 'peer' conversation is created here, by the paired Orca that opened it. */
    peerFingerprint?: string
    /** With `peerFingerprint`: the server this Orca dials that opened it. */
    environmentId?: string
    remoteParty: string | null
    /** The teammate whose share it came over, never as the mail itself says; read after `onFirstStore`. */
    teammateAsker?: BotRequestPerson | (() => BotRequestPerson | undefined)
    message: MessageInsert & { id: string; from: string }
    /** Resolve the first delivery's payload inside the savepoint. A duplicate skips it. */
    onFirstStore?: () => Pick<MessageInsert, 'payload'> | undefined
  }):
    | { message: MessageRow; duplicate: false }
    | { message: MessageRow | undefined; duplicate: true } {
    this.db.exec('SAVEPOINT peer_mail_insert')
    try {
      // A peer Run's conversation keeps its own queue sequence, so it never carries peer mail.
      if (this.orchestration.peerRuns.getPeerRunForConversation(params.conversationId)) {
        throw new OrchestrationError(
          'request_mismatch',
          `Conversation ${params.conversationId} belongs to a coordinated Run. Nothing was delivered.`,
          { effectsApplied: false }
        )
      }
      if (params.peerFingerprint !== undefined) {
        this.openPeerConversation(
          params.conversationId,
          params.peerFingerprint,
          params.environmentId
        )
      }
      if (this.getPeerMailMessage(params.message.id)) {
        this.db.exec('RELEASE peer_mail_insert')
        return {
          message: this.orchestration.inbox.getMessageById(params.message.id),
          duplicate: true
        }
      }
      const message = this.orchestration.messages.insertMessage({
        ...params.message,
        ...params.onFirstStore?.()
      })
      this.db
        .prepare(
          `INSERT INTO peer_mail_messages (message_id, conversation_id, sender_label, remote_party, teammate_asker)
         VALUES (?, ?, ?, ?, ?)`
        )
        .run(
          message.id,
          params.conversationId,
          params.message.from,
          params.remoteParty,
          storedAsker(
            typeof params.teammateAsker === 'function'
              ? params.teammateAsker()
              : params.teammateAsker
          )
        )
      this.db.exec('RELEASE peer_mail_insert')
      return { message, duplicate: false }
    } catch (error) {
      this.db.exec('ROLLBACK TO peer_mail_insert')
      this.db.exec('RELEASE peer_mail_insert')
      throw error
    }
  }
}
