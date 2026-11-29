// Open asks get re-verified: a bot's question to its owner unanswered for an hour wakes that bot's
// Home Chat once, with Orca's item mail, so it re-runs the check behind it and withdraws a question
// whose premise no longer holds. At most one wake per ask, ever; paced; skipped for paused or held
// bots before any chat is resolved; retired, with no turn, once its ask closes before the bot takes it.
// Every scheduler step runs one at a time; re-check mail waits until the start check has seen it.
import {
  botItemAskRecheckMailId,
  isBotItemAskRecheckMailId
} from '../../shared/bots/bot-item-ask-recheck-mail'
import { isBotGroupMemberSession } from '../../shared/bots/bot-group'
import { botItemStaleDays } from '../../shared/bots/bot-item-groups'
import type { Bot } from '../../shared/bot-types'
import type { MessageRow } from '../runtime/orchestration/db/orchestration-records'
import type { BotItemsRemote } from './bot-items-ops'
import type { BotItemAskRecheckRow } from './bot-item-ask-recheck-store'
import type { BotItemAskRecheckCandidate } from './bot-items-store'
import {
  BotItemAskRecheckCustody,
  type BotItemAskRecheckDeps as CustodyDeps
} from './bot-item-ask-recheck-custody'

export type BotItemAskRecheckDeps = CustodyDeps
type Db = NonNullable<ReturnType<BotItemAskRecheckDeps['db']>>

/** How long a question waits before its one wake: the single tunable. */
export const ASK_RECHECK_AFTER_MS = 60 * 60_000
/** At most this many wakes per window per host, one per pass; the window survives a restart. */
export const ASK_RECHECK_PACE = { wakes: 3, windowMs: 10 * 60_000 }
/** What one pass may read: Needs you items, items whose history it pairs, open wakes it re-checks. */
export const ASK_RECHECK_PASS_BUDGET = { items: 200, pairings: 20, wakes: 25 }

function warn(error: unknown): void {
  console.warn('[bots] items: question re-check', error)
}

export class BotItemAskRechecks {
  private readonly custody: BotItemAskRecheckCustody
  private ready = false
  private lane: Promise<unknown> = Promise.resolve()
  private starting: Promise<void> | null = null
  private ticking: Promise<void> | null = null
  private itemCursor: string | null = null
  private wakeCursor = 0
  private backlogTold = false
  private drained = false

  constructor(private readonly deps: BotItemAskRecheckDeps) {
    this.custody = new BotItemAskRecheckCustody(deps)
  }

  /** The scheduler's minute: one pass at a time; a minute during one is dropped. */
  tick(now: number): Promise<void> {
    if (!this.deps.enabled()) {
      return Promise.resolve()
    }
    this.ticking ??= this.exclusive(() => this.pass(now))
      .catch(warn)
      .finally(() => {
        this.ticking = null
      })
    return this.ticking
  }

  /** Items changed: a wake still unread whose ask closed is retired before a turn takes it. */
  itemsChanged(uids: readonly string[], now = Date.now()): Promise<void> {
    if (!this.deps.enabled() || uids.length === 0) {
      return Promise.resolve()
    }
    return this.exclusive(async () => {
      const store = await this.readyStore()
      const db = this.deps.db()
      if (store && db) {
        await this.reconcile(store, db, await store.askRecheckOpenRows(uids), now)
      }
    })
  }

  /** Every open wake checked before any re-check mail is handed over. Ready once every open wake
   *  was looked at; until then the mail waits, and its chats redrive afterwards. A wake whose read
   *  failed, or whose Home Chat read unknown, waits alone and is checked again. */
  start(now = Date.now()): Promise<void> {
    if (this.ready && !this.custody.checking()) {
      return Promise.resolve()
    }
    this.starting ??= this.exclusive(async () => {
      const store = await this.readyStore()
      const db = this.deps.db()
      if (store && db) {
        await this.checkAtStart(store, db, now)
      }
    })
      .catch(warn)
      .finally(() => {
        this.starting = null
      })
    return this.starting
  }

  /** With re-checks off after they ran: every open wake is retired and its unread mail dropped. */
  drain(): Promise<void> {
    if (this.drained) {
      return Promise.resolve()
    }
    return this.exclusive(async () => {
      const store = await this.readyStore()
      const db = this.deps.db()
      if (!store || !db || this.drained) {
        return
      }
      for (const row of await store.askRecheckOpenRows(null)) {
        if (row.messageId && row.sessionId) {
          const recorded = { ...row, messageId: row.messageId, sessionId: row.sessionId }
          await this.custody.retire(store, db, recorded)
        } else {
          await store.askRecheckSettle(row.ask, 'retired')
        }
      }
      this.drained = true
    }).catch(warn)
  }

  /** What a chat may be handed: live re-check mail is carried; mail not yet proven live waits (held);
   *  mail found stale, never seen once the start check ran, or any with re-checks off, is ended. */
  narrow(messages: MessageRow[]): { messages: MessageRow[]; ended: string[]; held: string[] } {
    const carried: MessageRow[] = []
    const ended: string[] = []
    const held: string[] = []
    for (const message of messages) {
      const verdict = this.verdictOf(message.id)
      if (verdict === 'carry') {
        carried.push(message)
      } else if (verdict === 'end') {
        ended.push(message.id)
      } else {
        held.push(message.id)
        this.custody.hold(message.to_handle)
        void this.start()
      }
    }
    return { messages: carried, ended, held }
  }

  /** Whether a direct unread read may show this message now. */
  admitsDirect(messageId: string): boolean {
    return this.verdictOf(messageId) === 'carry'
  }

  private verdictOf(messageId: string): 'carry' | 'hold' | 'end' {
    if (!isBotItemAskRecheckMailId(messageId)) {
      return 'carry'
    }
    const verdict = this.deps.enabled() ? this.custody.verdicts.get(messageId) : 'stale'
    return verdict === 'live'
      ? 'carry'
      : verdict === 'stale' || (!verdict && this.ready)
        ? 'end'
        : 'hold'
  }

  private exclusive<T>(work: () => Promise<T>): Promise<T> {
    const run = this.lane.then(work, work)
    this.lane = run.catch(() => undefined)
    return run
  }

  private async readyStore(): Promise<BotItemsRemote | null> {
    const store = this.deps.store()
    return store && (await store.askRecheckReady()) ? store : null
  }

  private async checkAtStart(store: BotItemsRemote, db: Db, now: number): Promise<void> {
    if (this.ready && !this.custody.checking()) {
      return
    }
    const rows = await store.askRecheckOpenRows(null)
    // Home Chat reads need the chat host: started first (opening nothing), so no wake is judged
    // against a Home that only reads unknown because the host is not up yet.
    if (rows.length > 0) {
      await this.deps.ensureHost().catch(warn)
    }
    await this.reconcile(store, db, rows, now)
    if (!this.ready) {
      this.ready = true
      this.custody.release()
    }
  }

  /** Each row against its mail; a row whose read failed stays checking, and waits for the next check. */
  private async reconcile(
    store: BotItemsRemote,
    db: Db,
    rows: readonly BotItemAskRecheckRow[],
    now: number
  ): Promise<void> {
    for (const row of rows) {
      try {
        await this.custody.settle(store, db, row, now)
      } catch (error) {
        warn(error)
      }
    }
  }

  private async pass(now: number): Promise<void> {
    const store = await this.readyStore()
    const db = this.deps.db()
    if (!store || !db) {
      return
    }
    await this.checkAtStart(store, db, now)
    if (!this.ready) {
      return
    }
    // A page of open wakes each minute, round the table: item changes retire the rest as they come.
    const wakes = await store.askRecheckOpenRows(
      null,
      this.wakeCursor,
      ASK_RECHECK_PASS_BUDGET.wakes
    )
    this.wakeCursor = wakes.length === ASK_RECHECK_PASS_BUDGET.wakes ? wakes.at(-1)!.ask : 0
    await this.reconcile(store, db, wakes, now)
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
      this.itemCursor,
      ASK_RECHECK_PASS_BUDGET
    )
    this.itemCursor = next
    const stale = candidates.filter((candidate) => candidate.stale)
    for (const candidate of stale) {
      await store.askRecheckSkipStale(candidate.ask, candidate.uid, now)
    }
    if (!this.backlogTold) {
      this.backlogTold = true
      console.info(
        `[bots] items: question re-check backlog: ${candidates.length - stale.length} due, ${stale.length} skipped as stale (first pass)`
      )
    }
    let hostReady = false
    for (const candidate of candidates
      .filter((each) => !each.stale)
      .toSorted((a, b) => a.askAt - b.askAt)) {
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
        if (await this.dispatch(store, db, bot, candidate, staleDays[bot.id] ?? null, now)) {
          return
        }
      } catch (error) {
        // One item that fails never stops the others.
        warn(error)
      }
    }
  }

  /** True once this candidate's wake is out; false when it must wait (held, no Home Chat, closed). */
  private async dispatch(
    store: BotItemsRemote,
    db: Db,
    bot: Bot,
    candidate: BotItemAskRecheckCandidate,
    staleDays: number | null,
    now: number
  ): Promise<boolean> {
    const sessionId = this.deps.homeChat(bot)
    if (
      !sessionId ||
      isBotGroupMemberSession(sessionId) ||
      (await this.deps.holdsMail(sessionId))
    ) {
      return false
    }
    const recorded = {
      ask: candidate.ask,
      uid: candidate.uid,
      messageId: botItemAskRecheckMailId(candidate.uid, candidate.ask),
      sessionId
    }
    // The intent is recorded only while the ask is open, in one store call, before any mail.
    if (!(await store.askRecheckBegin({ ...recorded, at: now, staleDays }))) {
      return false
    }
    const sent = await this.custody.deliver(store, db, recorded, candidate, staleDays, now)
    if (sent) {
      console.info(
        `[bots] items: question re-check sent for item ${candidate.uid} ask e${candidate.ask}, ${Math.round((now - candidate.askAt) / 60_000)} min old`
      )
    }
    return sent
  }
}
