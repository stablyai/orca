import { expect, it } from 'vitest'
import Database from '../../sqlite/sync-database'
import { createAgentSessionRecordTablesSql } from './database/journal-database-schema'
import { ensureJournalBotBudgetSchema } from './database/journal-bot-budget-schema'
import { recordBotBudgetSessionLineage } from './bot-budget-session-lineage'
import { writeAgentSessionStoreRows } from '../../runtime/agent-session/records/agent-session-record-rows'
import type { AgentSessionStoreRowWrites } from './journal-writer-store-row-changes'
import { captureForkBudgetOwner } from '../agent-session-wire/acquisition/agent-session-fork-budget-owner'
import type { AgentSessionForkedFrom } from '../../../shared/agent-session/lifecycle/records/agent-session-forked-from'

it('retains host-captured fork and clear ownership after intermediate records are deleted', () => {
  const db = new Database(':memory:')
  db.exec(createAgentSessionRecordTablesSql())
  ensureJournalBotBudgetSchema(db, 0)
  const commit = (upsert: [string, string][], remove: string[] = []) => {
    const writes: AgentSessionStoreRowWrites = {
      records: { upsert, remove },
      operations: { upsert: [], remove: [] },
      retiredClaimKeys: null,
      sessionTabs: null
    }
    db.exec('BEGIN IMMEDIATE')
    try {
      writeAgentSessionStoreRows(db, writes)
      recordBotBudgetSessionLineage(db, writes.records.upsert)
      db.exec('COMMIT')
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
  }
  try {
    const founding: { forkedFrom?: AgentSessionForkedFrom } = {}
    captureForkBudgetOwner(
      founding,
      { sessionId: 'legacy-primary', itemId: 'turn' },
      {
        captureBotUsageOwner: () => ({
          kind: 'bot',
          botId: 'bot-a',
          chatSessionId: 'legacy-primary'
        })
      }
    )
    commit([['b', JSON.stringify(founding)]])
    commit([['c', JSON.stringify({ forkedFrom: { sessionId: 'b' } })]])
    commit([], ['b'])
    commit([
      ['e', JSON.stringify({ forkedFrom: { sessionId: 'd' } })],
      ['d', '{}'],
      [
        'c',
        JSON.stringify({
          conversationCommand: {
            command: 'clear',
            phase: 'committed',
            replacementSessionId: 'd'
          }
        })
      ]
    ])
    commit([], ['c', 'd'])
    expect(
      db
        .prepare('SELECT bot_id,session_id FROM bot_budget_session_owners ORDER BY session_id')
        .all()
    ).toEqual([
      { bot_id: 'bot-a', session_id: 'b' },
      { bot_id: 'bot-a', session_id: 'c' },
      { bot_id: 'bot-a', session_id: 'd' },
      { bot_id: 'bot-a', session_id: 'e' }
    ])
    db.prepare("INSERT INTO bot_budget_unavailable VALUES('bot-b','dispatch:legacy',0,1)").run()
    commit([
      [
        'f',
        JSON.stringify({
          forkedFrom: {
            sessionId: 'deleted-worker',
            botUsageOwner: {
              kind: 'unknown',
              reason: 'worker',
              dispatchId: 'legacy'
            }
          }
        })
      ]
    ])
    expect(
      db.prepare("SELECT bot_id FROM bot_budget_session_owners WHERE session_id='f'").get()
    ).toEqual({ bot_id: 'bot-b' })
  } finally {
    db.close()
  }
})
