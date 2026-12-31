// Mail item events still owe their chats: what to send, what was sent, and the uploads it needs meanwhile.
import type SyncDatabase from '../../sqlite/sync-database'
import { AGENT_SESSION_ATTACHMENTS_DIR_NAME } from '#shared/agent-session/agent-session-attachments'
import {
  BOT_ITEM_QUESTION_CHECK_BACK_WHY,
  isQuestionCheckBack
} from './bot-item-waiting-check-back'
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
   *  and chat, with deferrable question reviews separate. `through` is the page's last write, or null when none are left. */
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
    const reviewIds = new Map<number, number[]>()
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
        const action = Number(row.action)
        let ids: number[] | undefined
        if (isQuestionCheckBack(event)) {
          ids = reviewIds.get(action) ?? []
          ids.push(event.id)
          reviewIds.set(action, ids)
        }
        const key = `${action} ${ids ? 'review' : 'item'} ${ownerBotId} ${chatId}`
        const mail = mails.get(key)
        const change = { event, item, workIsFor: this.workIsFor(item.uid) }
        if (mail) {
          mail.changes.push(change)
        } else {
          const askedByChatId = askingSiblingChat(this.db, event, item)
          mails.set(key, {
            id: event.id,
            ownerBotId,
            chatId,
            askedByChatId,
            changes: [change],
            ...(ids && { reviewIds: ids })
          })
        }
      }
    }
    // A deleted bot can clear the lead's debt while its inbox receipt still covers later siblings.
    for (const [action, ids] of reviewIds) {
      const last = ids.at(-1)
      if (last !== undefined && last - action + 1 > ids.length) {
        const cleared = this.db
          .prepare(
            `SELECT id FROM item_events WHERE id BETWEEN ? AND ? AND action = ?
             AND mail IS NULL AND json_extract(actor, '$.why') = ?`
          )
          .all(action, last, action, BOT_ITEM_QUESTION_CHECK_BACK_WHY)
        for (const row of cleared) {
          ids.push(Number(row.id))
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
