import { ItemReminderRetries, ItemReminderSchedule } from './item-reminder-schedule'
import { verifyReadBackQuestions } from './bot-item-question-receipt'
import { deliverItemReminder } from './bot-item-reminder-mail'
import type { ReminderRemote } from './bot-item-reminder-ops'
import { createHash } from 'node:crypto'
import type { ReplyTarget } from '../../external-conversations/external-conversation-types'
import type { BotItemsRemote } from './bot-items-ops'
import type { BotItemCommitted, ItemThreadBinding } from '#shared/bots/items/bot-item-committed'
import { BOT_ITEM_MAIL_SENDER } from '#shared/bots/items/bot-item-mail-sender'
import { BOT_ITEM_MAIL_ID_PREFIX } from '#shared/bots/items/bot-item-note-runs'
import type { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import type { BotItemRecord } from './bot-items-schema'

type Host = {
  store: ReminderRemote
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
  wake: (to: string, retryId?: string) => void | Promise<void>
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

  committed(event: BotItemCommitted, dispatchedAt = event.occurredAt) {
    if (!event.reminder || event.botId !== this.host.botId || this.stopped) {
      return
    }
    const check = this.record(event, dispatchedAt)
      .catch(() => console.warn('[bots] Could not record Item reminder, recovering from outbox'))
      .finally(() => this.checks.delete(check))
    this.checks.add(check)
    this.schedule?.request()
  }

  private async record(event: BotItemCommitted, dispatchedAt?: number) {
    const binding = event.reminder?.binding
    if (!binding || event.botId !== this.host.botId) {
      throw new Error('Unexpected Item reminder')
    }
    const db = this.database()
    const mail = `${BOT_ITEM_MAIL_ID_PREFIX}reminder_${digest(JSON.stringify([event.itemId, event.eventId]))}`
    const prior = await this.host.store.record(event, mail, event.occurredAt + QUIET)
    if (!prior.length || dispatchedAt === undefined || this.stopped) {
      return
    }
    // A later journal turn cannot establish who initiated this write.
    const turn = await this.host.turn(binding.sessionId)
    if (
      !turn ||
      !(turn.observedAt < Math.min(dispatchedAt, event.occurredAt)) ||
      this.stopped ||
      db !== this.database()
    ) {
      return
    }
    const echo = prior.some((id) => turn.mailIds.includes(id))
    await this.host.store.origin(mail, echo ? 'feedback' : 'waiting')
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
          await this.record(event)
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
    const rows = await this.host.store.due(this.host.botId, now)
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
            await this.host.store.stale(mail)
          }
          continue
        }
        const readRecipient =
          retry || db.inbox.getMessageById(mail)?.read
            ? await this.host.recipient(event)
            : undefined
        const admitted = readRecipient?.()
        if (admitted && !(await this.host.store.claim(mail))) {
          continue
        }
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
          await this.host.store.stale(mail)
          continue
        }
        const recipient = admitted && readRecipient?.()
        if (recipient?.id === event.botId && recipient.sessionId === event.binding.sessionId) {
          await deliverItemReminder(
            db,
            this.host.store,
            mail,
            event,
            item,
            recipient,
            this.host.wake
          )
        }
      } catch {
        console.warn('[bots] Item reminder delivery failed')
      } finally {
        this.delivering.delete(mail)
      }
    }
    return this.retries.next(this.host.store, this.host.botId)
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
    const row = await this.host.store.facts(mail)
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
      return this.host.store.receipt(mail, externalId, turn.id, replyId, messageId, hash)
    }
  }

  async readBack(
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
        const db = this.database()
        await verifyReadBackQuestions(
          this.host.store,
          sessionId,
          target.key.externalId,
          result,
          (event) => db === this.database() && this.live(event)
        )
      }
    } catch {
      console.warn('[bots] Could not verify an Item question receipt')
    }
  }
}
