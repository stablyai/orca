// Mail item events still owe their chats: what to send, what was sent, and the uploads it needs meanwhile.
import type SyncDatabase from '../../sqlite/sync-database'
import { AGENT_SESSION_ATTACHMENTS_DIR_NAME } from '#shared/agent-session/agent-session-attachments'
import { askingSiblingChat } from './bot-item-chat-questions'
import { commentUploads, type CommentUpload } from './bot-item-comment-attachment-body'
import { eventRecordOf } from './bot-items-rows'
import type { BotItemMail, BotItemRecord } from './bot-items-schema'
import type { BotItemsTables } from './bot-items-tables'
import type { BotItemTransactions } from './bot-item-transactions'

const OWED_MAIL_PAGE = 50

const NAMES_ATTACHMENT = `(json_array_length(data, '$.images') > 0
    OR instr(lower(json_extract(data, '$.text')), '${AGENT_SESSION_ATTACHMENTS_DIR_NAME}') > 0)`

export const OWED_ATTACHMENT_COMMENTS = `mail = 'owed' AND kind = 'commented'
  AND json_extract(actor, '$.kind') = 'owner'
  AND ${NAMES_ATTACHMENT}`

export class BotItemMailOutbox {
  constructor(
    private readonly db: SyncDatabase,
    private readonly canMutateSchema: boolean,
    private readonly tables: Pick<BotItemsTables, 'columns' | 'get'>,
    private readonly transactions: Pick<BotItemTransactions, 'run'>
  ) {}

  /** Mail the host still owes, a page of writes after `afterAction`, oldest first: one per write
   *  and chat. `through` is the page's last write, or null when none are left. */
  owedMail(afterAction: number): { mails: BotItemMail[]; through: number | null } {
    const columns = this.canMutateSchema ? `${this.tables.columns.event}, action` : '*'
    const rows = this.db
      .prepare(
        `SELECT ${columns} FROM item_events WHERE mail = 'owed' AND action IN (
           SELECT DISTINCT action FROM item_events WHERE mail = 'owed' AND action > ?
            ORDER BY action LIMIT ?)
          ORDER BY id`
      )
      .all(afterAction, OWED_MAIL_PAGE)
    const mails = new Map<string, BotItemMail>()
    const items = new Map<string, BotItemRecord | null>()
    let through: number | null = null
    for (const row of rows) {
      const event = eventRecordOf(row)
      let item = items.get(event.itemUid)
      if (item === undefined) {
        item = this.tables.get(event.itemUid)
        items.set(event.itemUid, item)
      }
      through = Math.max(through ?? 0, Number(row.action))
      if (item) {
        const { ownerBotId, chatId } = item
        const key = `${String(row.action)} ${ownerBotId} ${chatId}`
        const mail = mails.get(key)
        const change = { event, item, workIsFor: this.workIsFor(item.uid) }
        if (mail) {
          mail.changes.push(change)
        } else {
          const askedByChatId = askingSiblingChat(this.db, event, item)
          mails.set(key, { id: event.id, ownerBotId, chatId, askedByChatId, changes: [change] })
        }
      }
    }
    return { mails: [...mails.values()], through }
  }

  private workIsFor(uid: string): unknown {
    const sql = `SELECT json_extract(data, '$.workIsFor') AS v FROM item_events
      WHERE item_uid = ? AND kind = 'made' ORDER BY id LIMIT 1`
    const kept = this.db.prepare(sql).get(uid)?.v
    return typeof kept === 'string' ? JSON.parse(kept) : undefined
  }

  markMailSent(eventIds: readonly number[]): void {
    const sql =
      "UPDATE item_events SET mail = 'sent' WHERE mail = 'owed' AND id IN (SELECT value FROM json_each(?))"
    this.transactions.run(() => this.db.prepare(sql).run(JSON.stringify(eventIds)))
  }

  /** Accepted uploads stay with the outbox until mail has custody, even when the first chat is deleted. */
  owedCommentAttachmentUploads(root: string): string[] {
    const uploads = this.commentUploads(root, OWED_ATTACHMENT_COMMENTS)
    return [...new Set(uploads.map(({ uploadId }) => uploadId))]
  }

  /** Every upload these items' comments name, whoever wrote them. */
  commentAttachmentUploads(uids: readonly string[], root: string): CommentUpload[] {
    return this.commentUploads(
      root,
      `item_uid IN (SELECT value FROM json_each(?)) AND kind = 'commented' AND ${NAMES_ATTACHMENT}`,
      JSON.stringify(uids)
    )
  }

  /** The same of all the bot's items, by id. */
  botCommentUploads(botId: string, root: string): string[] {
    const where = `item_uid IN (SELECT uid FROM items WHERE owner_bot_id = ?) AND ${NAMES_ATTACHMENT}`
    const uploads = this.commentUploads(root, `kind = 'commented' AND ${where}`, botId)
    return [...new Set(uploads.map(({ uploadId }) => uploadId))]
  }

  private commentUploads(root: string, where: string, ...args: string[]): CommentUpload[] {
    const uploads: CommentUpload[] = []
    const rows = this.db
      .prepare(`SELECT ${this.tables.columns.event} FROM item_events WHERE ${where} ORDER BY id`)
      .iterate(...args)
    for (const row of rows) {
      uploads.push(...commentUploads(root, eventRecordOf(row)))
    }
    return uploads
  }
}
