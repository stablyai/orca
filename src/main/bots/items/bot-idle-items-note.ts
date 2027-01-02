// The notes a bot chat's turn carries beside its files, and the one on an item with nothing behind it.
import type { AgentJournalMessageItem } from '#shared/agent-session/journal/agent-session-journal-types'
import type { ReadStoppedItem } from './bot-stopped-item'

const IDLE_MEMO_MAX = 500
const STOP_CHARS = 4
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

/** Stops as the chat's record keeps them, newest first: three bytes of each event id. An empty key
 *  would read as damaged. */
const savedKey = (stops: readonly number[]): string =>
  stops
    .slice(0, SAVED_CHARS_MAX / STOP_CHARS)
    .map((stop) => Buffer.from([stop >> 16, stop >> 8, stop]).toString('base64url'))
    .join('') || '[]'

/** None from what an older build saved, JSON, which likewise reads these as none. */
const savedStops = (saved: string | null | undefined): number[] =>
  (saved?.match(/^(?:[\w-]{4})+$/) ? (saved.match(/.{4}/g) ?? []) : []).map((chars) =>
    Buffer.from(chars, 'base64url').readUIntBE(0, 3)
  )

/** The note on this chat's item with nothing behind it, the longest stopped not yet said: each stop is
 *  said once, one a turn. `memo` holds, per chat, the stops said, recorded only once the note is
 *  delivered. For a turn Orca started: under a person's words the line would be lost. */
export async function botIdleItemsNote(
  memo: Map<string, readonly number[]>,
  sessionId: string,
  recordedIdle: string | null | undefined,
  read: ReadStoppedItem
): Promise<BotTurnNote | null> {
  const remember = (stops: readonly number[]): void => {
    memo.delete(sessionId)
    memo.set(sessionId, stops)
    if (memo.size > IDLE_MEMO_MAX) {
      memo.delete(memo.keys().next().value ?? '')
    }
  }
  const before = memo.get(sessionId) ?? savedStops(recordedIdle)
  const { next, again } = await read(before)
  // What another turn recorded meanwhile stays: this read may have been given up on.
  const said = (memo.get(sessionId) ?? before).filter((stop) => !again.includes(stop))
  remember(said)
  if (!next) {
    return null
  }
  const now = [next.stop, ...said]
  return {
    text: `[Orca: Item ${next.number} ${next.title} is ${next.status} with no live worker or wake-up linked.${next.status === 'In progress' ? ' For an external wait, set it to Waiting with a note and link a wake-up.' : ''}]`,
    idleKey: savedKey(now),
    given: () => remember(now),
    unsay: () => {
      const left = (memo.get(sessionId) ?? said).filter((stop) => stop !== next.stop)
      remember(left)
      return savedKey(left)
    }
  }
}
