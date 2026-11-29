// Closes a bot side chat once every item it drove is done or canceled, nothing in it still runs and the
// owner has seen its last reply: after a countdown every device shows, paused while a desktop has it open
// or holds an unsent message (or an older desktop that can't say so is connected), skipped once the owner
// keeps it open for that set of items. Each chat's steps run one at a time; a close is admitted inside
// the session's own lane, so a message or hold that lands while it runs keeps the chat open.
import {
  BOT_CHAT_AUTO_CLOSE_MS,
  botChatAutoCloseKey,
  botChatCloseBlocker,
  botChatItemStamp,
  type BotChatCloseFacts
} from '../../shared/bots/bot-chat-auto-close'
import { KEPT_FOR_NEXT_READ } from './bot-chat-auto-close-marks'
import {
  BotChatAutoClosePhases,
  type BotChatHostFacts,
  type Phase,
  warnAutoClose
} from './bot-chat-auto-close-phases'

export type { BotChatAutoCloseDeps, BotChatHostFacts } from './bot-chat-auto-close-phases'

/** A turn's end is read once its status has settled, so the chat no longer reads as replying. */
export const BOT_CHAT_TURN_END_SETTLE_MS = 2_000

/** Change notices come in bursts; a bot's chats are read once per burst. */
export const BOT_CHAT_NOTICE_COALESCE_MS = 500

/** Change kinds that can start, pause or stop a countdown: items, a chat or its status, its workers,
 *  its waits. */
const RELEVANT_KINDS = new Set(['items', 'chats', 'status', 'workers', 'automations'])

export class BotChatAutoClose extends BotChatAutoClosePhases {
  private readonly botTimers = new Map<string, unknown>()

  /** The marks are read; `autoClosedAt` answers from them only after this. */
  ready(): Promise<void> {
    return this.deps.marks.ready()
  }

  /** When Orca closed the chat, while it stays closed. */
  autoClosedAt(botId: string, chatId: string): number | null {
    return this.deps.marks.closedAt(botChatAutoCloseKey(botId, chatId))
  }

  /** Arms the countdown when the chat is quiet with every item closed; never closes at once. */
  evaluate(botId: string, chatId: string): Promise<void> {
    return this.lane(botId, chatId, () => this.settle(botId, chatId, 'arm'))
  }

  /** A turn ended: its reply is unread until a window shows the chat; read the chat once its status
   *  settles. */
  turnEnded(botId: string, chatId: string): void {
    const key = botChatAutoCloseKey(botId, chatId)
    const at = this.deps.now()
    void this.lane(botId, chatId, async () => {
      await this.deps.marks.replyEnded(key, at)
    })
    this.deps.setTimer(() => void this.evaluate(botId, chatId), BOT_CHAT_TURN_END_SETTLE_MS)
  }

  /** A message reached the chat: anything counting stops, a close under way is refused, and a chat Orca
   *  closed opens again. */
  turnStarted(botId: string, chatId: string): Promise<void> {
    const key = botChatAutoCloseKey(botId, chatId)
    this.holds.bump(key)
    return this.lane(botId, chatId, async () => {
      this.drop(key, botId)
      if (this.deps.marks.closedAt(key) !== null) {
        await this.reopenNow(botId, chatId)
      }
    })
  }

  /** Mail reached the chat: a close under way is refused, and a chat Orca closed opens again to read it. */
  mailArrived(botId: string, chatId: string): Promise<void> {
    const key = botChatAutoCloseKey(botId, chatId)
    this.holds.bump(key)
    return this.lane(botId, chatId, async () => {
      await (this.deps.marks.closedAt(key) !== null
        ? this.reopenNow(botId, chatId)
        : this.settle(botId, chatId, 'arm'))
    })
  }

  /** A window shows the chat in front of its focused window: what it shows is seen. */
  shown(botId: string, chatId: string): Promise<void> {
    const key = botChatAutoCloseKey(botId, chatId)
    const at = this.deps.now()
    return this.lane(botId, chatId, async () => {
      // Already seen up to its last reply: nothing new to record, so nothing is written.
      if (this.deps.marks.replySeen(key) === 'seen') {
        return
      }
      await this.deps.marks.shown(key, at)
      await this.settle(botId, chatId, 'arm')
    })
  }

  /** A change notice for these bots (all when unnamed) of these kinds (any when unnamed): each bot's
   *  chats are read again, once per burst. */
  changesNoticed(scope: { botIds?: readonly string[]; kinds?: readonly string[] }): void {
    if (scope.kinds && !scope.kinds.some((kind) => RELEVANT_KINDS.has(kind))) {
      return
    }
    for (const botId of scope.botIds ?? this.deps.botIds()) {
      this.scheduleBot(botId)
    }
  }

  /** After a start: every countdown begins again from the full time. */
  async boot(): Promise<void> {
    await this.deps.marks.ready()
    const botIds = this.deps.botIds()
    // Rows read "Closed by Orca" once the marks are read.
    botIds.forEach((botId) => this.deps.changed(botId))
    await Promise.all(botIds.map((botId) => this.evaluateBot(botId)))
  }

  /** A client connected; one that shows chats but never holds them pauses every countdown. */
  clientConnected(connectionId: string, capabilities: readonly string[]): void {
    if (this.holds.clientConnected(connectionId, capabilities)) {
      this.resettle('counting')
    }
  }

  clientDisconnected(connectionId: string): void {
    if (this.holds.clientDisconnected(connectionId)) {
      this.resettle('held')
    }
  }

  /** A desktop has the chat open or an unsent message in it (`on`), or no longer does. */
  hold(botId: string, chatId: string, holder: string, on: boolean): Promise<void> {
    const key = botChatAutoCloseKey(botId, chatId)
    this.holds.hold(key, holder, on, () => {
      if (this.phases.get(key)?.phase === 'held') {
        void this.evaluate(botId, chatId)
      }
    })
    const phase = this.phases.get(key)?.phase
    // Holding pauses a countdown; the last hold ending starts it again.
    return (on && phase === 'counting') || (!on && phase === 'held' && !this.holds.isHeld(key))
      ? this.evaluate(botId, chatId)
      : Promise.resolve()
  }

  /** Keep open, from any device, for the chat's items as they are now. */
  keepOpen(botId: string, chatId: string): Promise<void> {
    const key = botChatAutoCloseKey(botId, chatId)
    this.holds.bump(key)
    return this.lane(botId, chatId, async () => {
      const facts = await this.readFacts(botId, chatId)
      if (!facts || botChatCloseBlocker(facts)) {
        return
      }
      // A keep that can't be saved is not shown as kept.
      if (await this.deps.marks.setKept(key, botChatItemStamp(facts.items))) {
        this.set(key, botId, { phase: 'kept' })
      }
    })
  }

  /** Close now: the owner's own close, from the window `holder` (whose own hold doesn't count); refused
   *  while the chat is busy again or another window holds it. An older client's standing pause is a
   *  stand-in for a countdown, not a hold on this explicit close. */
  closeNow(botId: string, chatId: string, holder?: string): Promise<void> {
    return this.lane(botId, chatId, async () => {
      const key = botChatAutoCloseKey(botId, chatId)
      if (!this.phases.has(key)) {
        return
      }
      const epoch = this.holds.epoch(key)
      const facts = await this.readFacts(botId, chatId)
      if (!facts || botChatCloseBlocker(facts) || this.holds.isHeld(key, holder, false)) {
        return
      }
      const closed = await this.deps.close(
        botId,
        chatId,
        'owner',
        () =>
          this.holds.epoch(key) === epoch &&
          !this.holds.isHeld(key, holder, false) &&
          !this.disposed
      )
      if (closed) {
        this.drop(key, botId)
      }
    })
  }

  /** The owner reopened a chat Orca closed: the same chat, kept open for its items as they are. Any
   *  other chat is left alone. */
  reopen(botId: string, chatId: string): Promise<void> {
    return this.lane(botId, chatId, async () => {
      if (this.deps.marks.closedAt(botChatAutoCloseKey(botId, chatId)) !== null) {
        await this.reopenNow(botId, chatId)
      }
    })
  }

  dispose(): void {
    this.disposed = true
    for (const phase of this.phases.values()) {
      if (phase.phase === 'counting') {
        this.deps.clearTimer(phase.timer)
      }
    }
    for (const timer of this.botTimers.values()) {
      this.deps.clearTimer(timer)
    }
    this.holds.dispose()
    this.phases.clear()
    this.botTimers.clear()
  }

  private scheduleBot(botId: string): void {
    if (this.disposed || this.botTimers.has(botId)) {
      return
    }
    const timer = this.deps.setTimer(() => {
      this.botTimers.delete(botId)
      void this.evaluateBot(botId)
    }, BOT_CHAT_NOTICE_COALESCE_MS)
    this.botTimers.set(botId, timer)
  }

  /** One read for all of the bot's chats; each chat then settles in its own lane. */
  private async evaluateBot(botId: string): Promise<void> {
    if (this.disposed) {
      return
    }
    const snapshot = await this.deps.botFacts(botId).catch((error: unknown) => {
      warnAutoClose(error)
      return null
    })
    if (!snapshot) {
      return
    }
    const settles: Promise<void>[] = []
    for (const [chatId, facts] of snapshot) {
      const key = botChatAutoCloseKey(botId, chatId)
      // A closed chat with nothing showing and no mark to correct has nothing to settle.
      if (facts.chat.closed && !this.phases.has(key)) {
        continue
      }
      settles.push(this.lane(botId, chatId, () => this.settle(botId, chatId, 'arm', facts)))
    }
    // A chat that showed a phase but is no longer read (gone, or no items) settles on its own read.
    const prefix = botChatAutoCloseKey(botId, '')
    for (const key of this.phases.keys()) {
      const chatId = key.slice(prefix.length)
      if (key.startsWith(prefix) && !snapshot.has(chatId)) {
        settles.push(this.evaluate(botId, chatId))
      }
    }
    await Promise.all(settles)
  }

  /** Every chat in `phase` reads again: a change to who can hold applies to them all. */
  private resettle(phase: Phase['phase']): void {
    for (const [key, current] of this.phases) {
      if (current.phase !== phase) {
        continue
      }
      const cut = key.indexOf('\u0000')
      void this.evaluate(key.slice(0, cut), key.slice(cut + 1))
    }
  }

  private async readFacts(botId: string, chatId: string): Promise<BotChatCloseFacts | null> {
    const raw = await this.deps.facts(botId, chatId)
    return raw ? this.withReply(botChatAutoCloseKey(botId, chatId), raw) : null
  }

  private withReply(key: string, raw: BotChatHostFacts): BotChatCloseFacts {
    const { desktopSaysUnread, ...facts } = raw
    return { ...facts, reply: desktopSaysUnread ? 'unread' : this.deps.marks.replySeen(key) }
  }

  private async reopenNow(botId: string, chatId: string): Promise<void> {
    const key = botChatAutoCloseKey(botId, chatId)
    const facts = await this.deps.facts(botId, chatId)
    // Kept in the same write that clears the close, so the next read can't re-arm it; items that can't
    // be read now are kept as they read next.
    await this.deps.marks.reopened(key, facts ? botChatItemStamp(facts.items) : KEPT_FOR_NEXT_READ)
    await this.deps.reopen(botId, chatId)
    this.deps.changed(botId)
  }

  private async settle(
    botId: string,
    chatId: string,
    step: 'arm' | 'fire',
    given?: BotChatHostFacts
  ): Promise<void> {
    const key = botChatAutoCloseKey(botId, chatId)
    // Taken before the read, so a message or hold that lands while it runs refuses the close.
    const epoch = this.holds.epoch(key)
    const raw = given ?? (await this.deps.facts(botId, chatId))
    if (!raw) {
      // Unreadable: nothing counts down, so nothing shows a deadline that will not come.
      this.drop(key, botId)
      return
    }
    const facts = this.withReply(key, raw)
    const blocker = botChatCloseBlocker(facts)
    const stamp = botChatItemStamp(facts.items)
    if (blocker !== 'closed' && this.deps.marks.closedAt(key) !== null) {
      // Opened again some other way: treat it as reopened, so it doesn't close again on its own.
      await this.deps.marks.reopened(key, stamp)
      this.drop(key, botId)
      return
    }
    if (blocker) {
      this.drop(key, botId)
      return
    }
    const kept = this.deps.marks.keptStamp(key)
    if (kept === stamp || kept === KEPT_FOR_NEXT_READ) {
      // Also refreshes an old keep, so a keep in use never ages out.
      await this.deps.marks.setKept(key, stamp)
      this.set(key, botId, { phase: 'kept' })
      return
    }
    if (kept !== null) {
      // Kept for an earlier set of items; new work has finished since.
      await this.deps.marks.setKept(key, null)
    }
    if (this.holds.isHeld(key)) {
      this.set(key, botId, { phase: 'held' })
      return
    }
    const current = this.phases.get(key)
    if (step === 'arm') {
      if (current?.phase !== 'counting') {
        this.arm(key, botId, chatId)
      }
      return
    }
    // A timer may run a moment early; the deadline is what every device shows.
    if (current?.phase !== 'counting' || current.closesAt > this.deps.now() + 1_000) {
      return
    }
    const closed = await this.deps.close(
      botId,
      chatId,
      'orca',
      () => this.holds.epoch(key) === epoch && !this.holds.isHeld(key) && !this.disposed
    )
    this.drop(key, botId)
    if (!closed) {
      // Refused (a message or hold came in) or failed: the chat stays open and reads again.
      await this.settle(botId, chatId, 'arm')
      return
    }
    await this.deps.marks.setClosed(key, this.deps.now())
    this.deps.changed(botId)
  }

  private arm(key: string, botId: string, chatId: string): void {
    const closesAt = this.deps.now() + BOT_CHAT_AUTO_CLOSE_MS
    const timer = this.deps.setTimer(
      () => void this.lane(botId, chatId, () => this.settle(botId, chatId, 'fire')),
      BOT_CHAT_AUTO_CLOSE_MS
    )
    this.set(key, botId, { phase: 'counting', closesAt, timer })
  }
}
