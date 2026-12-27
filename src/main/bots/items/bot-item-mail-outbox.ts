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
    const columns = this.canMutateSchema ? `${this.tables.columns.event}, action` : 'item_events.*'
    const pending = this.canMutateSchema
      ? 'SELECT event_id, write_id, bot_id, chat FROM item_question_mail'
      : 'SELECT NULL AS event_id, NULL AS write_id, NULL AS bot_id, NULL AS chat WHERE 0'
    const rows = this.db
      .prepare(
        `WITH checks AS NOT MATERIALIZED (${pending}),
          page AS (
            SELECT action FROM item_events WHERE mail = 'owed' AND action > ?
            UNION SELECT write_id FROM checks WHERE write_id > ?
            ORDER BY 1 LIMIT ?
          )
          SELECT ${columns}, NULL AS check_bot, NULL AS check_chat FROM item_events
            WHERE mail = 'owed' AND action IN page
          UNION ALL
          SELECT ${columns}, bot_id, chat FROM checks JOIN item_events ON id = event_id
            WHERE write_id IN page
          ORDER BY id`
      )
      .all(afterAction, afterAction, OWED_MAIL_PAGE)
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
        // Retries keep the original group and mail id even if an item has since moved.
        const ownerBotId = typeof row.check_bot === 'string' ? row.check_bot : item.ownerBotId
        const chatId = typeof row.check_chat === 'string' ? row.check_chat : item.chatId
        const key = `${String(row.action)} ${ownerBotId} ${chatId} ${row.check_bot ? 'check' : 'item'}`
        const mail = mails.get(key)
        if (mail) {
          mail.changes.push({ event, item })
        } else {
          const askedByChatId = askingSiblingChat(this.db, event, item)
          const changes = [{ event, item }]
          mails.set(key, { id: event.id, ownerBotId, chatId, askedByChatId, changes })
        }
      }
    }
    return { mails: [...mails.values()], through }
  }

  markMailSent(eventIds: readonly number[], skipped: readonly number[] = []): void {
    this.transactions.run(() => {
      const ids = JSON.stringify(eventIds)
      this.db
        .prepare(
          "UPDATE item_events SET mail = 'sent' WHERE mail = 'owed' AND id IN (SELECT value FROM json_each(?))"
        )
        .run(ids)
      if (!this.canMutateSchema) {
        return
      }
      // Retire the whole batch. Only a check that reached the inbox spends the question's reminder.
      const checks = this.db
        .prepare(`DELETE FROM item_question_mail
        WHERE event_id IN (SELECT value FROM json_each(?)) RETURNING event_id`)
        .all(skipped.length ? JSON.stringify([...eventIds, ...skipped]) : ids)
      if (checks.length) {
        const omitted = new Set(skipped)
        const sent = this.db.prepare("UPDATE item_events SET mail = 'sent' WHERE id = ?")
        for (const row of checks) {
          const id = Number(row.event_id)
          if (!omitted.has(id)) {
            sent.run(id)
          }
        }
      }
    })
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
