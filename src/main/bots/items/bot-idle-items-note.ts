// The notes a bot chat's turn carries beside its files, and the one on items nothing runs for.
import type { AgentJournalMessageItem } from '#shared/agent-session/journal/agent-session-journal-types'
import { parseBotItemEventId } from '#shared/bots/items/bot-items'
import type { BotIdleItemInChat } from '../chats/bot-active-work'

const IDLE_MEMO_MAX = 500

/** The Needs you lines a chat has, by item number. */
export type BotNeedsYouSaid = ReadonlyMap<number, string>

/** A note for a turn, and what to record once the turn has it. */
export type BotTurnNote = {
  text: string
  idleKey?: string
  turns?: string
  /** The chat's Needs you lines once the note is delivered; absent: the note says nothing of them. */
  needsYou?: BotNeedsYouSaid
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
  recorded?: {
    idleItems?: string | null
    personTurns?: string | null
    needsYou?: BotNeedsYouSaid | null
  }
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

function parseIdleMemo(raw?: string | null): Map<number, string> {
  try {
    const entries: unknown = raw ? JSON.parse(raw) : []
    const valid = (e: unknown): e is [number, string] =>
      Array.isArray(e) && typeof e[0] === 'number' && typeof e[1] === 'string'
    return Array.isArray(entries) ? new Map(entries.filter(valid)) : new Map()
  } catch {
    return new Map()
  }
}

/** The note on idle items this chat hasn't heard of since they went In progress; null when none. `memo`
 *  holds, per chat, each idle item's newest event when last said, recorded only once the note is delivered. */
export function botIdleItemsNote(
  memo: Map<string, Map<number, string>>,
  sessionId: string,
  idle: readonly BotIdleItemInChat[],
  sessionForChat: (chatId: string) => string | null,
  recordedIdle: string | null | undefined,
  /** Its last way out: how this bot asks its owner. */
  askOwner: string
): BotTurnNote | null {
  const own = idle.filter((item) => sessionForChat(item.chatId) === sessionId)
  const said = memo.get(sessionId) ?? parseIdleMemo(recordedIdle)
  const fresh = own
    .filter(({ number, since }) => (parseBotItemEventId(said.get(number) ?? '') ?? -1) < since)
    .map((item) => item.number)
  if (fresh.length === 0) {
    return null
  }
  const itemArg = fresh.length === 1 ? String(fresh[0]) : '<n>'
  const fix = `Otherwise start the work, set Waiting with what wakes you, or ${askOwner}. If an agent already running in a terminal is doing it, link that agent with \`worker-start --terminal <handle> --item ${itemArg} --spec '...'\`.`
  const text =
    fresh.length === 1
      ? `[Orca: Item ${fresh[0]} is In progress with no live worker or wake-up linked. If you are doing it in this chat, carry on. ${fix}]`
      : `[Orca: Items ${fresh.join(', ')} are In progress with no live worker or wake-up linked. If you are doing them in this chat, carry on. ${fix}]`
  const next = new Map([...said, ...own.map((item) => [item.number, item.key] as const)])
  // Keep the longest suffix that fits the persisted context key.
  let suffix = ''
  for (let entries = [...next], i = entries.length - 1; i >= 0; i--) {
    const candidate = JSON.stringify(entries[i]) + (suffix ? `,${suffix}` : '')
    if (candidate.length + 2 > 128) {
      break
    }
    suffix = candidate
  }
  const given = (): void => {
    memo.delete(sessionId)
    memo.set(sessionId, next)
    if (memo.size > IDLE_MEMO_MAX) {
      memo.delete(memo.keys().next().value ?? '')
    }
  }
  const unsay = (): void => {
    const now = memo.get(sessionId)
    if (now) {
      memo.set(
        sessionId,
        new Map([...now].filter(([n, key]) => !fresh.includes(n) || next.get(n) !== key))
      )
    }
  }
  return { text, ...(suffix ? { idleKey: `[${suffix}]` } : {}), given, unsay }
}
