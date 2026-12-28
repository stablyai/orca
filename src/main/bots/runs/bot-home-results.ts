import type { AgentJournalCursor } from '#shared/agent-session/journal/agent-session-journal-identity'
import type { Bot } from '#shared/bot-types'

type Result = NonNullable<Bot['unreadHomeResult']>

/** Only the newest passive result in each owner's Home, for the life of this host. */
export class BotHomeResults {
  private readonly pending = new Map<string, Result & { botId: string }>()

  delivered(botId: string, sessionId: string, result: Result): void {
    const prior = this.pending.get(sessionId)
    if (
      prior?.cursor.epoch === result.cursor.epoch &&
      prior.cursor.sequence >= result.cursor.sequence
    ) {
      return
    }
    this.pending.set(sessionId, { botId, ...result })
  }

  forOwner(bot: Pick<Bot, 'id' | 'chatSessionId'>): Result | undefined {
    const result = bot.chatSessionId && this.pending.get(bot.chatSessionId)
    if (!result || result.botId !== bot.id) {
      return undefined
    }
    const { cursor, at, outcome } = result
    return { cursor, at, outcome }
  }

  forget(bot: Pick<Bot, 'id' | 'chatSessionId'>, through?: AgentJournalCursor): boolean {
    const sessionId = bot.chatSessionId
    if (!sessionId || this.pending.get(sessionId)?.botId !== bot.id) {
      return false
    }
    return through ? this.read(sessionId, through) !== undefined : this.pending.delete(sessionId)
  }

  read(sessionId: string, observed: AgentJournalCursor): string | undefined {
    const result = this.pending.get(sessionId)
    if (
      !result ||
      result.cursor.epoch !== observed.epoch ||
      observed.sequence < result.cursor.sequence
    ) {
      return undefined
    }
    this.pending.delete(sessionId)
    return result.botId
  }
}
