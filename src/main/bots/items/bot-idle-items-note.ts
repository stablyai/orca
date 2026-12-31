// The notes a bot chat's turn carries beside its files, and the one on an item with nothing behind it.
import { createHash } from 'node:crypto'
import type { AgentJournalMessageItem } from '#shared/agent-session/journal/agent-session-journal-types'
import type { BotActiveWorkSection } from '../chats/bot-active-work'

const IDLE_MEMO_MAX = 500
const PRINT_CHARS = 4
/** What the chat's record keeps in one key. */
const SAVED_CHARS_MAX = 128

/** A note for a turn, and what to record once the turn has it. */
export type BotTurnNote = {
  text: string
  idleKey?: string
  turns?: string
  given: () => void
  /** The turn it was given to never ran; returns the `idleKey` that leaves, if it had one. */
  unsay?: () => string | undefined
}

/** A chat's notes for the turn starting now; `message` the person's message that opens it, if any. */
export type BotTurnNoteRead = (
  sessionId: string,
  botId: string,
  message?: Pick<
    AgentJournalMessageItem,
    'typedBy' | 'automationRun' | 'memorySource' | 'from' | 'command'
  >,
  clientMessageId?: string,
  recorded?: { idleItems?: string | null; personTurns?: string | null }
) => Promise<BotTurnNote | null>

/** `given`, recording `note` as had too. */
export function withNoteGiven<A extends unknown[]>(
  note: BotTurnNote | null,
  given: (...args: A) => void
): (...args: A) => void {
  return (...args) => {
    note?.given()
    given(...args)
  }
}

const printOf = (key: string): string =>
  createHash('sha256').update(key).digest('base64url').slice(0, PRINT_CHARS)

/** An empty key would read as damaged. */
const savedKey = (prints: readonly string[]): string =>
  prints.slice(0, SAVED_CHARS_MAX / PRINT_CHARS).join('') || '[]'

const savedPrints = (saved: string | null | undefined): Set<string> =>
  new Set(saved?.match(new RegExp(`.{${PRINT_CHARS}}`, 'g')) ?? [])

/** The note on this chat's item with nothing behind it, the longest stopped not yet said: each stop is
 *  said once, one a turn. `memo` holds, per chat, a print of each stop said, recorded only once the
 *  note is delivered. */
export function botIdleItemsNote(
  memo: Map<string, Set<string>>,
  sessionId: string,
  { idle = [], moving = [] }: Pick<BotActiveWorkSection, 'idle' | 'moving'>,
  sessionForChat: (chatId: string) => string | null,
  recordedIdle: string | null | undefined,
  /** Items this turn's mail is about: a turn that acts on one hasn't forgotten it. Null in a turn
   *  Orca didn't start, where the line would be lost under a person's words. */
  inMail: readonly string[] | null
): BotTurnNote | null {
  const said = new Set(memo.get(sessionId) ?? savedPrints(recordedIdle))
  moving.forEach((key) => said.delete(printOf(key)))
  const remember = (prints: Set<string>): void => {
    memo.delete(sessionId)
    memo.set(sessionId, prints)
    if (memo.size > IDLE_MEMO_MAX) {
      memo.delete(memo.keys().next().value ?? '')
    }
  }
  remember(said)
  const next =
    inMail &&
    idle.find(
      (item) =>
        sessionForChat(item.chatId) === sessionId &&
        !said.has(printOf(item.key)) &&
        !inMail.includes(item.uid)
    )
  if (!next) {
    return null
  }
  const print = printOf(next.key)
  const state = next.status === 'waiting' ? 'Waiting' : 'In progress'
  return {
    text: `[Orca: Item ${next.number} ${next.title} is ${state} with no live worker or wake-up linked.]`,
    idleKey: savedKey([print, ...said]),
    given: () => remember(new Set([print, ...said])),
    unsay: () => {
      const left = [...(memo.get(sessionId) ?? said)].filter((one) => one !== print)
      remember(new Set(left))
      return savedKey(left)
    }
  }
}
