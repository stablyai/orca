// The notes a bot chat's turn carries beside its files, and the one on items nothing runs for.
import type { AgentJournalMessageItem } from '#shared/agent-session/journal/agent-session-journal-types'
import type { IdleCandidate } from '../chats/bot-active-work'
import { prepareIdleMemo } from './bot-idle-item-memo'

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

/** The note on idle items this chat hasn't heard of in their current state; null when none. `memo`
 *  holds, per chat, each idle item's state last said, recorded only once the note is delivered. */
export function botIdleItemsNote(
  memo: Map<string, Map<number, string>>,
  sessionId: string,
  idle: readonly IdleCandidate[],
  sessionForChat: (chatId: string) => string | null,
  recordedIdle?: string | null
): BotTurnNote | null {
  const own = idle.filter((item) => sessionForChat(item.chatId) === sessionId)
  const receipt = prepareIdleMemo(memo, sessionId, own, recordedIdle)
  if (!receipt) {
    return null
  }
  const { fresh, ...delivery } = receipt
  const itemArg = fresh.length === 1 ? String(fresh[0]) : '<n>'
  const fix = `Otherwise start the work, set Waiting with what wakes you, or set Needs you. If an agent already running in a terminal is doing it, link that agent with \`worker-start --terminal <handle> --item ${itemArg} --spec '...'\`.`
  const text =
    fresh.length === 1
      ? `[Orca: Item ${fresh[0]} is In progress with no live worker or wake-up linked. If you are doing it in this chat, carry on. ${fix}]`
      : `[Orca: Items ${fresh.join(', ')} are In progress with no live worker or wake-up linked. If you are doing them in this chat, carry on. ${fix}]`
  return { text, ...delivery }
}
