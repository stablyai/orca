import type { AgentJournalMessageItem } from '../../shared/agent-session/journal/agent-session-journal-types'

/** A note for a turn, and what to record once the turn has it. */
export type BotTurnNote = {
  text: string
  idleKey?: string
  needsYouKey?: string
  turns?: string
  given: () => void
}

/** A chat's notes for the turn starting now; `message` the person's message that opens it, if any. */
export type BotTurnNoteRead = (
  sessionId: string,
  botId: string,
  message?: Pick<
    AgentJournalMessageItem,
    'typedBy' | 'automationRun' | 'from' | 'command' | 'origin' | 'memorySource'
  >,
  clientMessageId?: string,
  recorded?: {
    idleItems?: string | null
    needsYou?: string | null
    personTurns?: string | null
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
