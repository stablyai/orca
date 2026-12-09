import type Database from '../../sqlite/sync-database'
import type {
  BotBudgetOperation,
  BotBudgetUnavailable,
  BotBudgetOperationResult
} from '../../../shared/bots/bot-daily-budget'
import {
  readBotBudgetStatus,
  writeBotBudgetPolicy,
  recordBotBudgetUnavailable
} from './bot-budget-policy'

export type JournalBotBudgetMaintenance =
  | { kind: 'bot-budget'; operation: BotBudgetOperation }
  | { kind: 'bot-budget-owners'; sessionId: string }
  | { kind: 'bot-budget-active-sources'; botId: string }
  | { kind: 'bot-budget-owner-sessions'; botId: string }
  | { kind: 'bot-budget-unavailable'; input: BotBudgetUnavailable }
  | { kind: 'bot-budget-unavailable-end'; sourceId: string; now: number }

export type JournalBotBudgetMaintenanceResult =
  | { kind: 'bot-budget-owners'; botIds: string[] }
  | { kind: 'bot-budget-unavailable'; inserted: boolean }
  | { kind: 'bot-budget-active-sources'; sourceIds: string[] }
  | { kind: 'bot-budget-owner-sessions'; sessionIds: string[] }
  | BotBudgetOperationResult
  | null

export function applyJournalBotBudgetMaintenance(
  db: Database.Database,
  operation: JournalBotBudgetMaintenance
): JournalBotBudgetMaintenanceResult {
  switch (operation.kind) {
    case 'bot-budget-active-sources':
      return {
        kind: 'bot-budget-active-sources',
        sourceIds: db
          .prepare(
            'SELECT source_id FROM bot_budget_unavailable WHERE bot_id=? AND completed_at IS NULL'
          )
          .all(operation.botId)
          .map((row) => String(row.source_id))
      }
    case 'bot-budget-unavailable-end':
      db.prepare(
        'UPDATE bot_budget_unavailable SET completed_at=MAX(started_at,?) WHERE source_id=? AND completed_at IS NULL'
      ).run(operation.now, operation.sourceId)
      return null
    case 'bot-budget-unavailable':
      return {
        kind: 'bot-budget-unavailable',
        inserted: recordBotBudgetUnavailable(db, operation.input)
      }
    case 'bot-budget-owner-sessions':
      return {
        kind: 'bot-budget-owner-sessions',
        sessionIds: db
          .prepare('SELECT session_id FROM bot_budget_session_owners WHERE bot_id=?')
          .all(operation.botId)
          .map((row) => String(row.session_id))
      }
    case 'bot-budget-owners':
      return {
        kind: 'bot-budget-owners',
        botIds: db
          .prepare('SELECT bot_id FROM bot_budget_session_owners WHERE session_id=?')
          .all(operation.sessionId)
          .map((row) => String(row.bot_id))
      }
    case 'bot-budget': {
      const request = operation.operation
      return {
        kind: 'bot-budget',
        status:
          request.action === 'policy'
            ? writeBotBudgetPolicy(db, request.policy, Date.now())
            : readBotBudgetStatus(db, request.botId, Date.now())
      }
    }
  }
}
