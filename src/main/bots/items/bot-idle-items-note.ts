// The notes a bot chat's turn carries beside its files, and the one on items with nothing behind them.
import { createHash } from 'node:crypto'
import type { AgentJournalMessageItem } from '#shared/agent-session/journal/agent-session-journal-types'
import type { BotIdleItemInChat } from '../chats/bot-active-work'

const IDLE_MEMO_MAX = 500
const NAMED_MAX = 5
const PRINT_CHARS = 4
/** What the chat's record keeps in one key. */
const SAVED_CHARS_MAX = 128

/** A note for a turn, and what to record once the turn has it. */
export type BotTurnNote = {
  text: string
  idleKey?: string
  turns?: string
  given: () => void
  /** The turn it was given to never ran. */
  unsay?: () => void
}

/** A chat's notes for the turn starting now; `message` the person's message that opens it, if any. */
export type BotTurnNoteRead = (
  sessionId: string,
  botId: string,
  message?: Pick<AgentJournalMessageItem, 'typedBy' | 'automationRun' | 'from' | 'command'>,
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

const printOf = (item: BotIdleItemInChat): string =>
  createHash('sha256').update(item.key).digest('base64url').slice(0, PRINT_CHARS)

const savedPrints = (saved: string | null | undefined): Set<string> =>
  new Set(saved?.match(new RegExp(`.{${PRINT_CHARS}}`, 'g')) ?? [])

/** The note on this chat's items with nothing behind them, each said once per stop; null when none is
 *  new. `memo` holds, per chat, a print of each stop said, recorded only once the note is delivered. */
export function botIdleItemsNote(
  memo: Map<string, Set<string>>,
  sessionId: string,
  idle: readonly BotIdleItemInChat[],
  sessionForChat: (chatId: string) => string | null,
  recordedIdle: string | null | undefined,
  cliCommand: string,
  /** Items this turn's mail is about: a turn that acts on one hasn't forgotten it. */
  inMail: readonly string[] = []
): BotTurnNote | null {
  const own = idle.filter((item) => sessionForChat(item.chatId) === sessionId)
  const said = memo.get(sessionId) ?? savedPrints(recordedIdle)
  const remember = (prints: Set<string>): void => {
    memo.delete(sessionId)
    memo.set(sessionId, prints)
    if (memo.size > IDLE_MEMO_MAX) {
      memo.delete(memo.keys().next().value ?? '')
    }
  }
  // One with something behind it again is dropped, so its next stop is said.
  const standing = own.map(printOf).filter((print) => said.has(print))
  remember(new Set(standing))
  const fresh = own.filter((item) => !said.has(printOf(item)) && !inMail.includes(item.uid))
  const [first] = fresh
  if (!first) {
    return null
  }
  const state = (item: BotIdleItemInChat) => (item.status === 'waiting' ? 'Waiting' : 'In progress')
  const more = fresh.length - NAMED_MAX
  const named = fresh
    .slice(0, NAMED_MAX)
    .map((item) => `${item.number} ${item.title} (${state(item)})`)
  const text =
    fresh.length === 1
      ? `[Orca: Item ${first.number} ${first.title} is ${state(first)} with no live worker or wake-up linked.]`
      : `[Orca: ${fresh.length} items have no live worker or wake-up linked: ${named.join(', ')}${more > 0 ? ` and ${more} more (\`${cliCommand} bot item list\`)` : ''}.]`
  const freshPrints = fresh.map(printOf)
  const next = new Set([...freshPrints, ...standing])
  return {
    text,
    idleKey: [...next].slice(0, SAVED_CHARS_MAX / PRINT_CHARS).join(''),
    given: () => remember(next),
    unsay: () => {
      const now = memo.get(sessionId)
      if (now) {
        memo.set(sessionId, new Set([...now].filter((print) => !freshPrints.includes(print))))
      }
    }
  }
}
