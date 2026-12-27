import { ItemReminderRetries, ItemReminderSchedule } from './item-reminder-schedule'
import { verifyReadBackQuestions } from './bot-item-question-receipt'
import { deliverItemReminder, ensureReminderTables } from './bot-item-reminder-mail'
import { createHash } from 'node:crypto'
import type { ReplyTarget } from '../../external-conversations/external-conversation-types'
import type { BotItemsRemote } from './bot-items-ops'
import type {
  BotItemCommitted,
  ItemThreadBinding
} from '../../../shared/bots/items/bot-item-committed'
import { BOT_ITEM_MAIL_SENDER } from '../../../shared/bots/items/bot-item-mail-sender'
import { BOT_ITEM_MAIL_ID_PREFIX } from '../../../shared/bots/items/bot-item-note-runs'
import type { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import type { BotItemRecord } from './bot-items-schema'

type Host = {
  botId: string
  enabled?: () => boolean
  outbox?: () => Promise<Pick<BotItemsRemote, 'pendingReminders' | 'acknowledgeReminders'> | null>
  db: () => OrchestrationDb
  resolve: (event: BotItemCommitted) => ItemThreadBinding | null
  removed?: (event: Reminder) => boolean
  current: (uid: string, eventId: number) => Promise<BotItemRecord | null>
  recipient: (
    event: BotItemCommitted
  ) => Promise<() => { id: string; name: string; sessionId: string } | null>
  turn: (
    sessionId: string
  ) => Promise<{ id: string; observedAt: number; mailIds: string[]; exclusive: boolean } | null>
  wake: (to: string) => void | Promise<void>
}
export type Reminder = BotItemCommitted & { binding: ItemThreadBinding; askHash?: string }
const digest = (text: string) => createHash('sha256').update(text).digest('hex')
const QUIET = 20 * 60_000

export class ItemReminders {
  private initialized?: OrchestrationDb
  private schedule?: ItemReminderSchedule
  private readonly retries = new ItemReminderRetries()
  private stopped = false
  private readonly delivering = new Set<string>()
  private readonly checks = new Set<Promise<void>>()
  constructor(private readonly host: Host) {}

  private database() {
    const db = this.host.db()
    if (this.initialized !== db) {
      this.retries.reset()
      ensureReminderTables(db)
      this.initialized = db
    }
    return db
  }

  activeBot() {
    return !this.stopped && this.host.enabled?.() !== false ? this.host.botId : null
  }

  recheck() {
    if (this.retries.pending) {
      this.schedule?.request()
    }
  }

  committed(event: BotItemCommitted, recovered = false, dispatchedAt = event.occurredAt) {
    if (this.stopped || event.botId !== this.host.botId) {
      return
    }
    const binding = event.reminder?.binding
    if (!binding) {
      return
    }
    if (!recovered) {
      this.schedule?.request()
    }
    const db = this.database().db
    const mail = `${BOT_ITEM_MAIL_ID_PREFIX}reminder_${digest(JSON.stringify([event.itemId, event.eventId]))}`
    const prior = db
      .prepare(
        "SELECT mail FROM item_reminders WHERE uid=? AND delivery IN ('mailed','wake_pending')"
      )
      .all(event.itemId)
    const guard = prior.length > 0 && event.fromOwningChat
    const result = db
      .prepare(
        'INSERT OR IGNORE INTO item_reminders(mail,uid,event,bot,facts,due,delivery) VALUES(?,?,?,?,?,?,?)'
      )
      .run(
        mail,
        event.itemId,
        event.eventId,
        event.botId,
        JSON.stringify({
          ...event,
          reminder: undefined,
          binding,
          askHash: event.reminder?.askHash
        }),
        event.occurredAt + QUIET,
        guard ? 'origin_unknown' : 'waiting'
      )
    if (guard && result.changes && !recovered) {
      const check = this.host
        .turn(binding.sessionId)
        .then((turn) => {
          if (this.stopped || db !== this.database().db) {
            return
          }
          // A later journal turn cannot establish who initiated this write.
          if (!turn || !(turn.observedAt < Math.min(dispatchedAt, event.occurredAt))) {
            return
          }
          const echo = prior.some((row) => turn.mailIds.includes(String(row.mail)))
          db.prepare('UPDATE item_reminders SET delivery=? WHERE mail=?').run(
            echo ? 'feedback' : 'waiting',
            mail
          )
        })
        .catch(() => console.warn('[bots] Item reminder origin unknown'))
        .finally(() => this.checks.delete(check))
      this.checks.add(check)
    }
  }

  start(botId = this.host.botId, sessionId?: string) {
    if (botId !== this.host.botId || this.stopped) {
      return
    }
    this.retries.reset(sessionId)
    this.schedule ??= new ItemReminderSchedule(() => this.drain())
    this.schedule.request()
  }
  stop() {
    this.stopped = true
    this.schedule?.stop()
  }

  private live(event: Reminder) {
    if (this.stopped || event.botId !== this.host.botId) {
      return false
    }
    const current = this.host.resolve(event)
    const { sessionId, workspaceId, externalId, createdAt } = event.binding
    return (
      current?.sessionId === sessionId &&
      current.workspaceId === workspaceId &&
      current.externalId === externalId &&
      current.createdAt === createdAt
    )
  }

  async drain(now = Date.now()) {
    if (this.activeBot()) {
      const outbox = await this.host.outbox?.()
      if (outbox) {
        const events = await outbox.pendingReminders(this.host.botId)
        if (!this.activeBot()) {
          return
        }
        for (const event of events) {
          this.committed(event, true)
        }
        if (events.length) {
          await outbox.acknowledgeReminders(
            this.host.botId,
            events.map((event) => event.eventId)
          )
          this.schedule?.request()
        }
      }
    }
    await Promise.all(this.checks)
    if (!this.activeBot()) {
      return
    }
    const db = this.database()
    const rows = db.db
      .prepare(
        "SELECT mail,facts FROM item_reminders WHERE bot=? AND verification='pending_verification' AND delivery IN ('waiting','wake_pending') AND due<=? ORDER BY due"
      )
      .all(this.host.botId, now)
    for (const row of rows) {
      const mail = String(row.mail)
      if (this.delivering.has(mail)) {
        continue
      }
      this.delivering.add(mail)
      try {
        const event: Reminder = JSON.parse(String(row.facts))
        const retry = this.retries.attempt(mail, event.binding.sessionId, now)
        if (!this.live(event)) {
          if (this.activeBot() && this.host.removed?.(event)) {
            db.db
              .prepare(
                "UPDATE item_reminders SET delivery='stale' WHERE mail=? AND delivery IN ('waiting','wake_pending')"
              )
              .run(mail)
          }
          continue
        }
        const readRecipient =
          retry || db.inbox.getMessageById(mail)?.read
            ? await this.host.recipient(event)
            : undefined
        const item = await this.host.current(event.itemId, event.eventId)
        if (!this.live(event) || this.database() !== db) {
          continue
        }
        if (
          !item ||
          item.ownerBotId !== event.botId ||
          item.chatId !== event.chatId ||
          item.assigneeKind ||
          item.source.kind !== 'thread' ||
          (item.reassignEvent ?? 0) > event.eventId ||
          item.status !== event.status
        ) {
          db.db
            .prepare(
              "UPDATE item_reminders SET delivery='stale' WHERE mail=? AND delivery IN ('waiting','wake_pending')"
            )
            .run(mail)
          continue
        }
        const recipient = readRecipient?.()
        if (recipient?.id === event.botId && recipient.sessionId === event.binding.sessionId) {
          await deliverItemReminder(db, mail, event, item, recipient, this.host.wake)
        }
      } catch {
        console.warn('[bots] Item reminder delivery failed')
      } finally {
        this.delivering.delete(mail)
      }
    }
    return this.retries.next(db, this.host.botId)
  }

  async capture(
    sessionId: string,
    botId: string,
    externalId: string,
    replyId: string,
    text: string,
    requestedAt: number
  ) {
    if (this.stopped || botId !== this.host.botId || !text.trim()) {
      return
    }
    const db = this.database()
    const turn = await this.host.turn(sessionId)
    if (!turn?.exclusive || !(turn.observedAt < requestedAt) || turn.mailIds.length !== 1) {
      return
    }
    const mail = turn.mailIds[0]!
    const row = db.db
      .prepare(
        "SELECT facts FROM item_reminders WHERE mail=? AND delivery IN ('mailed','wake_pending')"
      )
      .get(mail)
    const message = db.inbox.getMessageById(mail)
    if (
      !row ||
      message?.from_handle !== BOT_ITEM_MAIL_SENDER ||
      message.to_handle !== `orca_session_id:${sessionId}`
    ) {
      return
    }
    const event: Reminder = JSON.parse(String(row.facts))
    if (
      !this.live(event) ||
      event.binding.sessionId !== sessionId ||
      event.binding.externalId !== externalId
    ) {
      return
    }
    const hash = digest(text)
    return (messageId: string) => {
      if (!messageId || !this.live(event) || db !== this.database()) {
        return
      }
      db.db
        .prepare(
          'INSERT OR IGNORE INTO item_reply_receipts(mail,thread,turn,reply,message,hash) VALUES(?,?,?,?,?,?)'
        )
        .run(mail, externalId, turn.id, replyId, messageId, hash)
    }
  }

  readBack(
    botId: string,
    sessionId: string,
    target: ReplyTarget | null | undefined,
    result: Record<string, unknown>
  ) {
    try {
      if (
        botId === this.activeBot() &&
        target?.key.source === 'slack' &&
        target.bot?.kind === 'bot' &&
        target.bot.botId === botId
      ) {
        verifyReadBackQuestions(
          this.database(),
          sessionId,
          target.key.externalId,
          result,
          (event) => this.live(event)
        )
      }
    } catch {
      console.warn('[bots] Could not verify an Item question receipt')
    }
  }

  state(uid: string, event: number) {
    return this.database()
      .db.prepare('SELECT verification FROM item_reminders WHERE uid=? AND event=?')
      .get(uid, event)?.verification
  }
}
