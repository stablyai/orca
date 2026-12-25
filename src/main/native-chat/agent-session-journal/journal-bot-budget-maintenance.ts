import type Database from '../../sqlite/sync-database'
import { rememberBotBudgetSourceEnd } from './bot-budget-coverage-observation'
import { beginBotBudgetUnmeteredSource } from './bot-budget-unmetered-admission'
import type {
  BotBudgetOperation,
  BotBudgetUnavailable,
  BotBudgetOperationResult,
  BotBudgetUnmeteredSource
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
  | { kind: 'bot-budget-source-begin'; input: BotBudgetUnmeteredSource }
  | {
      kind: 'bot-budget-unavailable-end'
      sourceId: string
      now: number
      incarnation?: string
      throughIncarnation?: number
    }

/** Every budget operation, and no other maintenance, carries a `bot-budget` kind. */
export function isJournalBotBudgetMaintenance<T extends { kind: string }>(
  operation: T
): operation is Extract<T, JournalBotBudgetMaintenance> {
  return operation.kind.startsWith('bot-budget')
}

export type JournalBotBudgetMaintenanceResult =
  | { kind: 'bot-budget-owners'; botIds: string[] }
  | { kind: 'bot-budget-unavailable'; inserted: boolean }
  | { kind: 'bot-budget-active-sources'; sourceIds: string[] }
  | { kind: 'bot-budget-owner-sessions'; sessionIds: string[] }
  | { kind: 'bot-budget-source-begin'; botIds: string[] }
  | BotBudgetOperationResult
  | null

export function applyJournalBotBudgetMaintenance(
  db: Database.Database,
  operation: JournalBotBudgetMaintenance
): JournalBotBudgetMaintenanceResult {
  switch (operation.kind) {
    case 'bot-budget-source-begin':
      return {
        kind: 'bot-budget-source-begin',
        botIds: beginBotBudgetUnmeteredSource(db, operation.input)
      }
    case 'bot-budget-active-sources':
      return {
        kind: 'bot-budget-active-sources',
        sourceIds: db
          .prepare(
            `SELECT source_id FROM bot_budget_unavailable WHERE bot_id=? AND completed_at IS NULL
            UNION SELECT source_id FROM bot_budget_unavailable_history WHERE bot_id=? AND completed_at IS NULL`
          )
          .all(operation.botId, operation.botId)
          .map((row) => String(row.source_id))
      }
    case 'bot-budget-unavailable-end':
      if (operation.throughIncarnation !== undefined) {
        if (
          !operation.sourceId.startsWith('remote-task:') ||
          !Number.isSafeInteger(operation.throughIncarnation) ||
          operation.throughIncarnation < 0
        ) {
          throw new Error('Invalid remote coverage end')
        }
        rememberBotBudgetSourceEnd(db, {
          ...operation,
          incarnation: `through:${operation.throughIncarnation}`
        })
      }
      rememberBotBudgetSourceEnd(db, operation)
      for (const row of db
        .prepare(`SELECT bot_id,incarnation FROM bot_budget_unavailable WHERE source_id=?
        UNION SELECT bot_id,incarnation FROM bot_budget_unavailable_history WHERE source_id=?`)
        .all(operation.sourceId, operation.sourceId)) {
        const incarnation = String(row.incarnation)
        if (
          incarnation !== (operation.incarnation ?? '') &&
          !(
            operation.throughIncarnation !== undefined &&
            /^\d+$/.test(incarnation) &&
            Number(incarnation) <= operation.throughIncarnation
          )
        ) {
          continue
        }
        recordBotBudgetUnavailable(db, {
          botId: String(row.bot_id),
          sourceId: operation.sourceId,
          now: operation.now,
          incarnation,
          active: false
        })
      }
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
