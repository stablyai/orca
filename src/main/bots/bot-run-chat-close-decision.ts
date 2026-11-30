import type { Bot } from '../../shared/bot-types'
import {
  botRunChatCloseAfterMs,
  type BotRunChatCloseAfter
} from '../../shared/bots/bot-run-chat-close'
import type { Entry, RunChatListFile } from './bot-run-chat-close-list'

/** One of the bot's chats as the closer sees it now; null when it is gone or closed. */
export type BotRunChatState = {
  lastActivityAt: number
  /** Home Chats, chats linked to a thread and chats run elsewhere never close on their own. */
  kept: boolean
  /** Open on a screen or in a tab, or not checkable right now: not now, checked again later. */
  inUse: boolean
}

/** This host's list, one change per line; the last line for a chat wins. */
export type BotRunChatCloseDeps = RunChatListFile & {
  /** Read the current writer's durable close cause, when that format is available. */
  readAutomaticRetirement?: (sessionId: string) => Promise<'automatic' | 'other' | 'unverified'>
  now: () => number
  bots: () => readonly Bot[]
  hostDefault: () => BotRunChatCloseAfter
  /** Throws while chat records can't be read, so a sweep then never mistakes a chat for gone. */
  ready: () => Promise<void>
  /** Reads this one chat's record; for one an agent reopened, its own tab doesn't count as in use. */
  chat: (bot: Bot, sessionId: string, reopened: boolean) => BotRunChatState | null
  /** An automation that starts a new conversation each run made this chat. */
  wasRunChat: (sessionId: string) => boolean
  /** The chats automations run in, read once per sweep. */
  automationChats: () => ReadonlySet<string>
  /** Busy: a turn or a usage-limit wait, or an automation that runs in it; `item`: it owns an open
   *  item. Null when neither. */
  busy: (
    bot: Bot,
    sessionId: string,
    automationChats: ReadonlySet<string>
  ) => Promise<'busy' | 'item' | (() => boolean) | null>
  /** The chat's /clear root, which the list is keyed by. */
  rootOf: (sessionId: string) => string
  /** It asked another bot, here or on a paired computer, and the answer hasn't come back, or mail
   *  for it is still on its way. Read in the close's own lane too, so none lands on a closed chat. */
  owesReply: (sessionId: string) => boolean
  /** Closes it once `admit` agrees in the session's own lane, and only while it is idle. */
  close: (
    sessionId: string,
    admit: () => boolean,
    beforeRetire: () => Promise<(() => boolean) | null>
  ) => Promise<boolean>
}

/** What stays of a due entry: null once the chat closed or isn't one to close, else a later start. */
export async function decideRunChat(
  deps: BotRunChatCloseDeps,
  targetRoots: ReadonlySet<string>,
  entry: Entry,
  bot: Bot,
  now: number,
  automationChats: ReadonlySet<string>,
  waking = false
): Promise<Entry | null> {
  const path = deps.path()
  const parked = (hold: NonNullable<Entry['parked']>): Entry => ({
    ...restarted(entry, deps.now()),
    parked: hold
  })
  const waiting = (): Entry | 'due' | null => {
    if (deps.path() !== path) {
      return entry
    }
    const current = deps.bots().find((candidate) => candidate.id === bot.id)
    if (!current) {
      return entry
    }
    const chat = deps.chat(current, entry.sessionId, entry.reopened === true)
    if (!chat || chat.kept) {
      return null
    }
    if (chat.inUse) {
      return parked(true)
    }
    // Re-read each time: Close after can change while the checks run.
    const ms = botRunChatCloseAfterMs(current, deps.hostDefault())
    const since = Math.max(entry.since, chat.lastActivityAt)
    return !waking && (ms === null || since + ms > now) ? restarted(entry, since) : 'due'
  }
  const first = waiting()
  if (first !== 'due') {
    return first
  }
  // Each of these ends on its own: the chat is parked until what ends it wakes it.
  if (deps.owesReply(entry.sessionId)) {
    return parked(true)
  }
  const busy = await deps.busy(bot, entry.sessionId, automationChats)
  if (busy === 'busy' || busy === 'item') {
    return parked(busy === 'item' ? 'item' : true)
  }
  if (waking) {
    return restarted(entry, now)
  }
  // A turn, a wake, a question, an open tab, an automation saved to run in it or a new Close
  // after may come up to the close itself.
  const admit = () =>
    waiting() === 'due' && !deps.owesReply(entry.sessionId) && !targetRoots.has(entry.sessionId)
  const closed = await deps.close(
    entry.sessionId,
    () => (busy?.() ?? true) && admit(),
    async () => {
      const latest = await deps.busy(bot, entry.sessionId, automationChats)
      return latest === 'busy' || latest === 'item' ? null : () => (latest?.() ?? true) && admit()
    }
  )
  if (closed) {
    return null
  }
  const after = waiting()
  if (after !== 'due') {
    return after
  }
  const hold = await deps.busy(bot, entry.sessionId, automationChats)
  if (hold === 'item') {
    return parked('item')
  }
  return hold === 'busy' || deps.owesReply(entry.sessionId) || targetRoots.has(entry.sessionId)
    ? parked(true)
    : restarted(entry, deps.now())
}

/** The entry counting down from `since`, unparked; an agent's reopen stays marked. */
export function restarted(entry: Entry, since: number): Entry {
  const { sessionId, botId, reopened } = entry
  return { sessionId, botId, since, ...(reopened ? { reopened } : {}) }
}
