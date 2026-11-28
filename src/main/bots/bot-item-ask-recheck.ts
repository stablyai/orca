// Open asks get re-verified: a bot's question to its owner unanswered for an hour wakes that bot's
// Home Chat once, with Orca's item mail, so it re-runs the check behind it and withdraws a question
// whose premise no longer holds. At most one wake per ask, ever; paced; skipped for paused or held
// bots before any chat is resolved; retired, with no turn, once its ask closes before the bot takes it.
import type { Bot } from '../../shared/bot-types'
import { BOT_ITEM_MAIL_SENDER } from '../../shared/bots/bot-item-mail-sender'
import {
  botItemAskRecheckMailId,
  isBotItemAskRecheckMailId
} from '../../shared/bots/bot-item-ask-recheck-mail'
import { isBotGroupMemberSession } from '../../shared/bots/bot-group'
import { botItemStaleDays } from '../../shared/bots/bot-item-groups'
import type { MessageRow } from '../runtime/orchestration/db/orchestration-records'
import type { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import type { BotItemsRemote } from './bot-items-ops'
import type { BotItemAskRecheckRow } from './bot-item-ask-recheck-store'
import type { BotItemAskRecheckCandidate } from './bot-items-store'
import { BOT_ITEM_ASK_RECHECK_SUBJECT, botItemAskRecheckNote } from './bot-item-ask-recheck-note'

/** How long a question waits before its one wake: the single tunable. */
export const ASK_RECHECK_AFTER_MS = 60 * 60_000
/** At most this many wakes per window per host, one per pass; the window survives a restart. */
export const ASK_RECHECK_PACE = { wakes: 3, windowMs: 10 * 60_000 }
/** Needs you items a pass reads, a page at a time: each reads its open ask once. */
const SCAN_PAGE = 50

export type BotItemAskRecheckDeps = {
  /** The default-off switch. */
  enabled: () => boolean
  store: () => BotItemsRemote | null
  db: () => OrchestrationDb | null
  bots: () => readonly Bot[]
  /** Starts the chat host, opening no tab: the passive Home Chat read needs it. */
  ensureHost: () => Promise<void>
  /** The bot's Home Chat session taking mail now, read without creating or showing anything. */
  homeChat: (bot: Bot) => string | null
  /** Whether that chat holds mail now (a usage-limit stop, a paused bot); a failed read holds. */
  holdsMail: (sessionId: string) => Promise<boolean>
  notifyArrived: (to: string) => void
  /** Withdraws the cards a chat would be handed for mail it no longer owes. */
  withdrawStale: (mailboxes: readonly string[]) => void
  /** Has a chat's queue look at its mail again. */
  redrive: (sessionId: string) => void
  chatTitle: (chatId: string) => string | null
}

type Verdict = 'live' | 'stale'

function mailboxOf(sessionId: string): string {
  return `orca_session_id:${sessionId}`
}

function sessionOfMailbox(handle: string): string | null {
  return handle.startsWith('orca_session_id:') ? handle.slice('orca_session_id:'.length) : null
}

function warn(error: unknown): void {
  console.warn('[bots] items: question re-check', error)
}

export class BotItemAskRechecks {
  /** Each re-check mail this run checked: live is carried, stale is retired. */
  private readonly verdicts = new Map<string, Verdict>()
  /** Chats whose re-check mail waited on the startup check, redriven once it is done. */
  private readonly held = new Set<string>()
  private started: Promise<void> | null = null
  private ready = false
  private running: Promise<void> | null = null
  private cursor: string | null = null
  private backlogTold = false

  constructor(private readonly deps: BotItemAskRecheckDeps) {}

  /** The scheduler's minute: one pass at a time; a minute during one is dropped. */
  tick(now: number): Promise<void> {
    if (!this.deps.enabled()) {
      return Promise.resolve()
    }
    this.running ??= this.pass(now)
      .catch(warn)
      .finally(() => {
        this.running = null
      })
    return this.running
  }

  /** Items changed: a wake still unread whose ask closed is retired before a turn takes it. */
  async itemsChanged(uids: readonly string[], now = Date.now()): Promise<void> {
    const store = this.deps.store()
    if (!this.deps.enabled() || !store || uids.length === 0 || !(await store.askRecheckReady())) {
      return
    }
    await this.reconcile(store, await store.askRecheckOpenRows(uids), now)
  }

  /** At startup, before any re-check mail is handed over: every pending and sent wake is checked.
   *  Until the items file is open and that check ran, re-check mail waits; then its chats redrive. */
  start(now = Date.now()): Promise<void> {
    if (this.ready) {
      return Promise.resolve()
    }
    this.started ??= this.checkAtStart(now)
      .then((checked) => {
        if (checked) {
          this.ready = true
          for (const sessionId of this.held) {
            this.deps.redrive(sessionId)
          }
          this.held.clear()
        }
      }, warn)
      .finally(() => {
        this.started = null
      })
    return this.started
  }

  private async checkAtStart(now: number): Promise<boolean> {
    const store = this.deps.store()
    if (!store || !(await store.askRecheckReady())) {
      return false
    }
    await this.reconcile(store, await store.askRecheckOpenRows(null), now)
    return true
  }

  /** The mail a chat's next pass may carry: re-check mail not yet checked this run waits for the
   *  startup check; mail found stale (or any, with re-checks off) is ended, so no turn takes it. */
  narrow(messages: MessageRow[]): { messages: MessageRow[]; ended: string[] } {
    if (!messages.some((message) => isBotItemAskRecheckMailId(message.id))) {
      return { messages, ended: [] }
    }
    const carried: MessageRow[] = []
    const ended: string[] = []
    for (const message of messages) {
      if (!isBotItemAskRecheckMailId(message.id)) {
        carried.push(message)
        continue
      }
      const verdict = this.deps.enabled() ? this.verdicts.get(message.id) : 'stale'
      if (verdict === 'live') {
        carried.push(message)
      } else if (verdict === 'stale' || this.ready) {
        ended.push(message.id)
      } else {
        const sessionId = sessionOfMailbox(message.to_handle)
        if (sessionId) {
          this.held.add(sessionId)
        }
        void this.start()
      }
    }
    return { messages: carried, ended }
  }

  private async pass(now: number): Promise<void> {
    const store = this.deps.store()
    if (!store || !(await store.askRecheckReady())) {
      return
    }
    await this.start(now)
    if (!this.ready) {
      return
    }
    await this.reconcileAll(now)
    if (
      (await store.askRechecksMailedSince(now - ASK_RECHECK_PACE.windowMs)) >=
      ASK_RECHECK_PACE.wakes
    ) {
      return
    }
    const bots = this.deps.bots()
    const staleDays = Object.fromEntries(
      bots.map((bot) => [bot.id, botItemStaleDays(bot.itemsStale)])
    )
    const { candidates, next } = await store.askRecheckCandidates(
      now,
      ASK_RECHECK_AFTER_MS,
      staleDays,
      this.cursor,
      SCAN_PAGE
    )
    this.cursor = next
    const stale = candidates.filter((candidate) => candidate.stale)
    for (const candidate of stale) {
      await store.askRecheckSkipStale(candidate.ask, candidate.uid, now)
    }
    if (!this.backlogTold) {
      this.backlogTold = true
      console.info(
        `[bots] items: question re-check backlog: ${candidates.length - stale.length} due, ${stale.length} skipped as stale (first page)`
      )
    }
    const due = candidates
      .filter((candidate) => !candidate.stale)
      .toSorted((a, b) => a.askAt - b.askAt)
    let hostReady = false
    for (const candidate of due) {
      try {
        const bot = bots.find((entry) => entry.id === candidate.ownerBotId)
        // Paused or gone: nothing is resolved, created or shown for it.
        if (!bot || bot.paused) {
          continue
        }
        if (!hostReady) {
          await this.deps.ensureHost()
          hostReady = true
        }
        if (await this.dispatch(store, bot, candidate, staleDays[bot.id] ?? null, now)) {
          return
        }
      } catch (error) {
        // One item that fails never stops the others.
        warn(error)
      }
    }
  }

  /** True once this candidate's wake is mailed; false when it must wait (held, no Home Chat, closed). */
  private async dispatch(
    store: BotItemsRemote,
    bot: Bot,
    candidate: BotItemAskRecheckCandidate,
    staleDays: number | null,
    now: number
  ): Promise<boolean> {
    const sessionId = this.deps.homeChat(bot)
    if (!sessionId || isBotGroupMemberSession(sessionId)) {
      return false
    }
    if (await this.deps.holdsMail(sessionId)) {
      return false
    }
    if (!(await store.askRecheckStillOpen(candidate.uid, candidate.ask, now, staleDays))) {
      return false
    }
    const messageId = botItemAskRecheckMailId(candidate.uid, candidate.ask)
    // The intent is kept before the mail: a crash between them is settled by the next reconcile.
    if (
      !(await store.askRecheckBegin({
        ask: candidate.ask,
        uid: candidate.uid,
        messageId,
        sessionId,
        at: now
      }))
    ) {
      return false
    }
    this.send(messageId, sessionId, candidate)
    await store.askRecheckSettle(candidate.ask, 'sent')
    console.info(
      `[bots] items: question re-check sent for item ${candidate.uid} ask e${candidate.ask}, ${Math.round((now - candidate.askAt) / 60_000)} min old`
    )
    return true
  }

  private send(messageId: string, sessionId: string, candidate: BotItemAskRecheckCandidate): void {
    const db = this.deps.db()
    if (!db) {
      throw new Error('orchestration database unavailable')
    }
    this.verdicts.set(messageId, 'live')
    const to = mailboxOf(sessionId)
    if (!db.getMessageById(messageId)) {
      db.insertMessage({
        id: messageId,
        from: BOT_ITEM_MAIL_SENDER,
        to,
        type: 'status',
        subject: BOT_ITEM_ASK_RECHECK_SUBJECT,
        body: botItemAskRecheckNote({
          number: candidate.number,
          ask: candidate.ask,
          gist: candidate.gist,
          askedFrom: this.deps.chatTitle(candidate.askChatId)
        }),
        payload: JSON.stringify({
          recheck: { uid: candidate.uid, ask: `e${candidate.ask}` }
        }),
        orcaAuthored: 'item-mail'
      })
    }
    this.deps.notifyArrived(to)
  }

  private async reconcileAll(now: number): Promise<void> {
    const store = this.deps.store()
    if (!store || !(await store.askRecheckReady())) {
      return
    }
    await this.reconcile(store, await store.askRecheckOpenRows(null), now)
  }

  private async reconcile(
    store: BotItemsRemote,
    rows: readonly BotItemAskRecheckRow[],
    now: number
  ): Promise<void> {
    for (const row of rows) {
      try {
        await this.settle(store, row, now)
      } catch (error) {
        warn(error)
      }
    }
  }

  /** One pending or sent wake against its mail as the orchestration database holds it. */
  private async settle(store: BotItemsRemote, row: BotItemAskRecheckRow, now: number) {
    const db = this.deps.db()
    if (!db || !row.messageId || !row.sessionId) {
      return
    }
    const message = db.getMessageById(row.messageId)
    const to = message?.to_handle ?? mailboxOf(row.sessionId)
    const bot = this.deps.bots().find((entry) => entry.id === row.ownerBotId)
    const home = bot ? this.deps.homeChat(bot) : null
    // Only a Home Chat read that names another chat proves it was replaced; no read proves nothing.
    const replaced = home !== null && home !== row.sessionId
    const open = !replaced && (await store.askRecheckStillOpen(row.uid, row.ask, now))
    if (row.outcome === 'pending') {
      if (!message) {
        // The intent outlived a crash before its mail: nothing was sent, so the ask is a candidate
        // again, still open or not, and still at most one mail.
        await store.askRecheckForget(row.ask)
        return
      }
      await store.askRecheckSettle(row.ask, 'sent')
      if (db.areUnreadMessages(to, [row.messageId]) && open) {
        // A crash between the mail and its mark: the chat may never have heard of it.
        this.verdicts.set(row.messageId, 'live')
        this.deps.notifyArrived(to)
        return
      }
    }
    if (!message) {
      await store.askRecheckSettle(row.ask, 'retired')
      return
    }
    if (!db.areUnreadMessages(to, [row.messageId])) {
      // A turn took it: the ask's fate is the bot's now, and the row leaves the reconcile.
      this.verdicts.set(row.messageId, 'live')
      await store.askRecheckSettle(row.ask, 'taken')
      return
    }
    if (open) {
      this.verdicts.set(row.messageId, 'live')
      return
    }
    this.verdicts.set(row.messageId, 'stale')
    db.markAsReadAndDelivered([row.messageId], { kind: 'dropped', why: 'question-recheck-stale' })
    this.deps.withdrawStale([to])
    await store.askRecheckSettle(row.ask, 'retired')
    console.info(`[bots] items: question re-check retired for item ${row.uid} ask e${row.ask}`)
  }
}
