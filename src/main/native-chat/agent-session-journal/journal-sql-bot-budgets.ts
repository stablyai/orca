import type {
  BotBudgetOperation,
  BotBudgetUnavailable,
  BotDailyBudgetStatus,
  BotBudgetUnmeteredSource
} from '../../../shared/bots/bot-daily-budget'
import type { JournalSqlOwner } from './journal-sql-owner'

export class JournalSqlBotBudgets {
  constructor(private readonly writer: Pick<JournalSqlOwner, 'maintain'>) {}
  async beginUnmeteredSource(input: BotBudgetUnmeteredSource): Promise<string[]> {
    const result = await this.writer.maintain({ kind: 'bot-budget-source-begin', input })
    if (
      !result ||
      typeof result !== 'object' ||
      !('kind' in result) ||
      result.kind !== 'bot-budget-source-begin'
    ) {
      throw new Error('Source admission was not committed')
    }
    return result.botIds
  }
  async apply(operation: BotBudgetOperation): Promise<BotDailyBudgetStatus> {
    const result = await this.writer.maintain({ kind: 'bot-budget', operation })
    if (
      !result ||
      typeof result !== 'object' ||
      !('kind' in result) ||
      result.kind !== 'bot-budget'
    ) {
      throw new Error('The journal returned no budget decision')
    }
    return result.status
  }
  async endUnavailable(input: {
    sourceId: string
    now: number
    incarnation?: string
    throughIncarnation?: number
  }): Promise<void> {
    await this.writer.maintain({ kind: 'bot-budget-unavailable-end', ...input })
  }
  async markUnavailable(input: BotBudgetUnavailable): Promise<boolean> {
    const result = await this.writer.maintain({ kind: 'bot-budget-unavailable', input })
    if (
      !result ||
      typeof result !== 'object' ||
      !('kind' in result) ||
      result.kind !== 'bot-budget-unavailable'
    ) {
      throw new Error('Bot coverage was not committed')
    }
    return result.inserted
  }
  async activeSources(botId: string): Promise<string[]> {
    const result = await this.writer.maintain({ kind: 'bot-budget-active-sources', botId })
    if (
      !result ||
      typeof result !== 'object' ||
      !('kind' in result) ||
      result.kind !== 'bot-budget-active-sources'
    ) {
      throw new Error('Bot coverage sources are unavailable')
    }
    return result.sourceIds
  }
  async ownerSessions(botId: string): Promise<string[]> {
    const result = await this.writer.maintain({ kind: 'bot-budget-owner-sessions', botId })
    if (
      !result ||
      typeof result !== 'object' ||
      !('kind' in result) ||
      result.kind !== 'bot-budget-owner-sessions'
    ) {
      throw new Error('Bot admission sessions are unavailable')
    }
    return result.sessionIds
  }
  async owners(sessionId: string): Promise<string[]> {
    const result = await this.writer.maintain({ kind: 'bot-budget-owners', sessionId })
    if (
      !result ||
      typeof result !== 'object' ||
      !('kind' in result) ||
      result.kind !== 'bot-budget-owners'
    ) {
      throw new Error('Bot admission ownership is unavailable')
    }
    return result.botIds
  }
}
