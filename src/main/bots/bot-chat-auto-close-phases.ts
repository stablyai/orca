// A bot chat countdown's per-chat state: its phase as every device sees it, and the lane its steps run
// in one at a time, after the marks are read.
import {
  botChatAutoCloseKey,
  type BotChatAutoCloseView,
  type BotChatCloseFacts
} from '../../shared/bots/bot-chat-auto-close'
import type { BotChatAutoCloseMarks } from './bot-chat-auto-close-marks'
import { BotChatHolds } from './bot-chat-auto-close-holds'

/** What the host reads about a chat; whether its last reply was seen comes from the marks, unless the
 *  desktop's Agents list says it is unread. */
export type BotChatHostFacts = Omit<BotChatCloseFacts, 'reply'> & { desktopSaysUnread: boolean }

export type BotChatAutoCloseDeps = {
  now: () => number
  setTimer: (run: () => void, ms: number) => unknown
  clearTimer: (handle: unknown) => void
  /** Null when the bot has no such chat or it can't be read: nothing counts down. */
  facts: (botId: string, chatId: string) => Promise<BotChatHostFacts | null>
  /** Every chat of the bot that drove an item, read together; null when the bot can't be read. */
  botFacts: (botId: string) => Promise<ReadonlyMap<string, BotChatHostFacts> | null>
  botIds: () => readonly string[]
  /** `orca`: the countdown ran out; `owner`: Close now. `admit` is asked in the session's lane right
   *  before it stops; true once the chat closed, false when it was refused or failed. */
  close: (
    botId: string,
    chatId: string,
    by: 'orca' | 'owner',
    admit: () => boolean
  ) => Promise<boolean>
  /** Shows the same chat's tab again, so it reads and takes mail as before. */
  reopen: (botId: string, chatId: string) => Promise<void>
  marks: BotChatAutoCloseMarks
  /** Clients re-read the bot's chats. */
  changed: (botId: string) => void
}

export type Phase =
  | { phase: 'counting'; closesAt: number; timer: unknown }
  | { phase: 'held' }
  | { phase: 'kept' }

export const warnAutoClose = (error: unknown): void => console.warn('[bots] chat auto-close', error)

export abstract class BotChatAutoClosePhases {
  protected readonly phases = new Map<string, Phase>()
  private readonly lanes = new Map<string, Promise<void>>()
  protected readonly holds: BotChatHolds
  protected disposed = false

  constructor(protected readonly deps: BotChatAutoCloseDeps) {
    this.holds = new BotChatHolds(deps)
  }

  view(botId: string, chatId: string): BotChatAutoCloseView | null {
    const phase = this.phases.get(botChatAutoCloseKey(botId, chatId))
    if (!phase) {
      return null
    }
    return phase.phase === 'counting'
      ? { phase: 'counting', closesAt: phase.closesAt }
      : { phase: phase.phase }
  }

  protected set(key: string, botId: string, next: Phase): void {
    const current = this.phases.get(key)
    if (current?.phase === 'counting' && current !== next) {
      this.deps.clearTimer(current.timer)
    }
    this.phases.set(key, next)
    if (current?.phase !== next.phase || next.phase === 'counting') {
      this.deps.changed(botId)
    }
  }

  protected drop(key: string, botId: string): void {
    const current = this.phases.get(key)
    if (!current) {
      return
    }
    if (current.phase === 'counting') {
      this.deps.clearTimer(current.timer)
    }
    this.phases.delete(key)
    this.deps.changed(botId)
  }

  protected lane(botId: string, chatId: string, step: () => Promise<void>): Promise<void> {
    const key = botChatAutoCloseKey(botId, chatId)
    // Marks are read from disk once; no step reads or writes them before that.
    const run = (this.lanes.get(key) ?? this.deps.marks.ready())
      .then(() => this.deps.marks.ready())
      .then(() => (this.disposed ? undefined : step()))
      .catch(warnAutoClose)
    this.lanes.set(key, run)
    void run.finally(() => {
      if (this.lanes.get(key) === run) {
        this.lanes.delete(key)
      }
    })
    return run
  }
}
