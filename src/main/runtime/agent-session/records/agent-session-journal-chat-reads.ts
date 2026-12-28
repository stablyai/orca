import { setImmediate } from 'node:timers/promises'
import type {
  AutomationQueuedCard,
  AutomationQueuedPrompts
} from '../../../native-chat/agent-session-journal/chat-reads/journal-message-chats'
import type { JournalFirstSubmittedPrompt } from '../../../native-chat/agent-session-journal/chat-reads/journal-domain-first-submitted-prompt'
import type { JournalSqlDatabase } from '../../../native-chat/agent-session-journal/database/journal-sql-database'

/** What the journal's reader pool answers about chats without opening one. */
export class AgentSessionJournalChatReads {
  constructor(private readonly journal: Pick<JournalSqlDatabase, 'readers'>) {}

  /** The chats that hold a message by this id: a send Orca lost track of, found again by its id. */
  chatsHoldingMessage = async (messageId: string): Promise<string[]> => {
    const read = await this.journal.readers.database({ kind: 'message-chats', messageId })
    if (read.kind !== 'message-chats') {
      throw new Error('journal reader returned no chats')
    }
    return read.sessionIds
  }

  /** The automation's prompts still queued, found without opening a chat. */
  cardsQueuedByAutomation = async (
    prompts: AutomationQueuedPrompts
  ): Promise<AutomationQueuedCard[]> => {
    const read = await this.journal.readers.database({
      kind: 'automation-queue-cards',
      ...prompts
    })
    if (read.kind !== 'automation-queue-cards') {
      throw new Error('journal reader returned no cards')
    }
    return read.cards
  }

  chatBytes = async (
    sessionIds: readonly string[],
    signal: AbortSignal
  ): Promise<Map<string, number>> => {
    const bytes = new Map<string, number>()
    for (let start = 0; start < sessionIds.length; start += 32) {
      const read = await this.journal.readers.database(
        { kind: 'chat-bytes', sessionIds: sessionIds.slice(start, start + 32) },
        { signal }
      )
      if (read.kind !== 'chat-bytes') {
        throw new Error('journal reader returned no chat sizes')
      }
      for (const [id, size] of read.bytes) {
        bytes.set(id, size)
      }
      await setImmediate(undefined, { signal })
    }
    return bytes
  }

  /** One reader-pool point read: the earliest user message submitted at/after `sinceMs`. */
  async firstSubmittedUserPrompt(
    sessionId: string,
    sinceMs: number
  ): Promise<JournalFirstSubmittedPrompt> {
    const result = await this.journal.readers.point({
      sessionId,
      operation: { kind: 'first-submitted-prompt', sinceMs }
    })
    if (result.kind !== 'first-submitted-prompt') {
      throw new Error(`journal reader answered ${result.kind} for first-submitted-prompt`)
    }
    return result.first
  }
}
