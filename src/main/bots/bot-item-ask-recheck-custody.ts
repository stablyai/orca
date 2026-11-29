// Each re-check wake against its mail, for the scheduler: what may be handed over (live), what waits
// (checking, or not yet seen since start), and what is ended (stale). A wake keeps the recipient
// recorded with its intent; it goes out only to that chat's lineage, is retired on a proven
// replacement or a closed ask, and waits while either is unknown. Retiring is recorded before the mail
// is dropped, so a crash between them never reads as a turn having taken it.
import type { Bot } from '../../shared/bot-types'
import { botItemStaleDays } from '../../shared/bots/bot-item-groups'
import type { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import type { BotItemsRemote } from './bot-items-ops'
import type { BotItemAskRecheckRow } from './bot-item-ask-recheck-store'
import type { BotItemAskRecheckCandidate } from './bot-items-store'
import {
  askRecheckMailbox,
  askRecheckSessionOf,
  insertAskRecheckMail
} from './bot-item-ask-recheck-mailbox'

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
  /** A chat's /clear lineage root: a successor is the same chat. */
  rootOf: (sessionId: string) => string
  /** Whether that chat holds mail now (a usage-limit stop, a paused bot); a failed read holds. */
  holdsMail: (sessionId: string) => Promise<boolean>
  notifyArrived: (to: string) => void
  /** Withdraws the cards a chat would be handed for mail it no longer owes. */
  withdrawStale: (mailboxes: readonly string[]) => void
  /** Hands a mailbox's waiting mail to the chat that receives it now, cards included. */
  redrive: (mailbox: string) => void
  chatTitle: (chatId: string) => string | null
}

export type Verdict = 'live' | 'stale' | 'checking'

type Recorded = Pick<BotItemAskRecheckRow, 'ask' | 'uid'> & { messageId: string; sessionId: string }

export class BotItemAskRecheckCustody {
  readonly verdicts = new Map<string, Verdict>()
  private readonly held = new Set<string>()

  constructor(private readonly deps: BotItemAskRecheckDeps) {}

  hold(mailbox: string): void {
    this.held.add(mailbox)
  }

  /** Some wake still waits on a read: its mail or its Home Chat. */
  checking(): boolean {
    return [...this.verdicts.values()].includes('checking')
  }

  /** Hands held mail on: all of it once the start check is done, else one mailbox. */
  release(mailbox?: string): void {
    const mailboxes =
      mailbox === undefined ? [...this.held] : this.held.has(mailbox) ? [mailbox] : []
    for (const each of mailboxes) {
      this.held.delete(each)
      this.deps.redrive(each)
    }
  }

  sameLineage(session: string | null, recorded: string): boolean {
    return session !== null && this.deps.rootOf(session) === this.deps.rootOf(recorded)
  }

  /** Puts a recorded wake's mail in for its recorded chat and confirms its ask is still open; it
   *  waits (checking) until then. False when it did not go out live. */
  async deliver(
    store: BotItemsRemote,
    db: OrchestrationDb,
    row: Recorded,
    facts: Pick<BotItemAskRecheckCandidate, 'number' | 'gist' | 'askChatId'>,
    staleDays: number | null,
    now: number
  ): Promise<boolean> {
    this.verdicts.set(row.messageId, 'checking')
    const put = insertAskRecheckMail(db, row.messageId, row.sessionId, { ...row, ...facts }, () =>
      this.deps.chatTitle(facts.askChatId)
    )
    if (!put.inserted && !this.sameLineage(askRecheckSessionOf(put.to), row.sessionId)) {
      await this.retire(store, db, row)
      return false
    }
    await store.askRecheckSettle(row.ask, 'sent')
    if ((await store.askRecheckFacts(row.uid, row.ask, now, staleDays))?.open !== true) {
      await this.retire(store, db, row)
      return false
    }
    this.verdicts.set(row.messageId, 'live')
    const mailbox = askRecheckMailbox(row.sessionId)
    this.deps.notifyArrived(mailbox)
    this.release(mailbox)
    return true
  }

  /** Ends a wake: retiring recorded, its unread mail dropped and its cards withdrawn, then retired. */
  async retire(store: BotItemsRemote, db: OrchestrationDb, row: Recorded): Promise<void> {
    await store.askRecheckSettle(row.ask, 'retiring')
    this.verdicts.set(row.messageId, 'stale')
    const message = db.getMessageById(row.messageId)
    if (message && db.areUnreadMessages(message.to_handle, [row.messageId])) {
      db.markAsReadAndDelivered([row.messageId], { kind: 'dropped', why: 'question-recheck-stale' })
      this.deps.withdrawStale([message.to_handle])
    }
    await store.askRecheckSettle(row.ask, 'retired')
    this.verdicts.delete(row.messageId)
    console.info(`[bots] items: question re-check retired for item ${row.uid} ask e${row.ask}`)
  }

  /** One open wake against its mail and its ask. Throws (so the caller defers it) when a read fails. */
  async settle(
    store: BotItemsRemote,
    db: OrchestrationDb,
    row: BotItemAskRecheckRow,
    now: number
  ): Promise<void> {
    if (!row.messageId || !row.sessionId) {
      await store.askRecheckSettle(row.ask, 'retired')
      return
    }
    const recorded: Recorded = { ...row, messageId: row.messageId, sessionId: row.sessionId }
    // Held until this check proves it live or ended: a read that fails leaves it waiting, not lost.
    this.verdicts.set(row.messageId, 'checking')
    const message = db.getMessageById(row.messageId)
    // Retiring, an intent whose item is gone, or mail addressed to another chat: ended.
    if (
      row.outcome === 'retiring' ||
      row.ownerBotId === null ||
      (message && !this.sameLineage(askRecheckSessionOf(message.to_handle), row.sessionId))
    ) {
      await this.retire(store, db, recorded)
      return
    }
    if (message && !db.areUnreadMessages(message.to_handle, [row.messageId])) {
      // A turn took it, whatever its ask did since: the bot's now; the row leaves the reconcile.
      if (row.outcome === 'pending') {
        await store.askRecheckSettle(row.ask, 'sent')
      }
      await store.askRecheckSettle(row.ask, 'taken')
      this.verdicts.delete(row.messageId)
      return
    }
    const bot = this.deps.bots().find((entry) => entry.id === row.ownerBotId)
    if (!bot) {
      // Bots off, or not read yet: unknown, so it waits.
      return
    }
    const staleDays = botItemStaleDays(bot.itemsStale)
    const facts = await store.askRecheckFacts(row.uid, row.ask, now, staleDays)
    const home = this.deps.homeChat(bot)
    // Only a Home Chat read naming another lineage proves a replacement; no read proves nothing.
    const replaced = home !== null && !this.sameLineage(home, row.sessionId)
    if (!facts?.open || replaced) {
      await this.retire(store, db, recorded)
      return
    }
    if (!message && row.outcome !== 'pending') {
      // Sent mail that is gone (a reset database): nothing is left to hand over.
      await this.retire(store, db, recorded)
      return
    }
    if (home === null) {
      // Home Chat unknown (no host yet, closed, records unread): neither live nor replaced. The wake
      // waits, its mail held, until a later check reads Home.
      if (message) {
        this.hold(message.to_handle)
      }
      return
    }
    if (!message) {
      // An intent whose mail never went in goes now to its recorded chat, or waits while its bot is
      // paused or its mail held.
      if (!bot.paused && !(await this.deps.holdsMail(row.sessionId))) {
        await this.deliver(store, db, recorded, facts, staleDays, now)
      }
      return
    }
    const sentNow = row.outcome === 'pending' && (await store.askRecheckSettle(row.ask, 'sent'))
    this.verdicts.set(row.messageId, 'live')
    if (sentNow) {
      // A crash between the mail and its mark: the chat may never have heard of it.
      this.deps.notifyArrived(message.to_handle)
    }
    this.release(message.to_handle)
  }
}
