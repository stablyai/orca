import { expect, it } from 'vitest'
import Database from '../../sqlite/sync-database'
import { createAgentSessionRecordTablesSql } from './database/journal-database-schema'
import { ensureJournalBotBudgetSchema } from './database/journal-bot-budget-schema'
import { recordBotBudgetSessionLineage } from './bot-budget-session-lineage'
import { writeAgentSessionStoreRows } from '../../runtime/agent-session/records/agent-session-record-rows'
import { ensureAgentSessionPastConversationsTable } from '../../runtime/agent-session/records/agent-session-past-conversation-rows'
import type { AgentSessionStoreRowWrites } from './writing/journal-writer-store-row-changes'
import {
  agentSessionLeaseFixture,
  agentSessionRecordFixture
} from '../../../shared/agent-session/lifecycle/records/agent-session-record.test-fixture'
import { encodeAgentSessionRecord } from '../../../shared/agent-session/lifecycle/records/agent-session-record-stored-form'
import type { AgentSessionRecord } from '../../../shared/agent-session/lifecycle/agent-session-record'

it('materializes readable lineage once and propagates late evidence after ancestors are removed', () => {
  const db = new Database(':memory:')
  db.exec(createAgentSessionRecordTablesSql())
  ensureAgentSessionPastConversationsTable(db)
  ensureJournalBotBudgetSchema(db, 0)
  const row = (id: string, overrides: Partial<AgentSessionRecord> = {}): [string, string] => [
    id,
    JSON.stringify(
      encodeAgentSessionRecord({
        ...agentSessionRecordFixture(agentSessionLeaseFixture({ sessionId: id })),
        ...overrides
      })
    )
  ]
  const fork = (sessionId: string) => ({
    sessionId,
    itemId: 'turn',
    childBoundary: { kind: 'start' as const }
  })
  const commit = (upsert: [string, string][], remove: string[] = []) => {
    const writes: AgentSessionStoreRowWrites = {
      records: { upsert, remove },
      operations: { upsert: [], remove: [] },
      retiredClaimKeys: null,
      sessionTabs: null,
      pastConversations: []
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
    commit([
      row('session-b', {
        forkedFrom: {
          ...fork('legacy-primary'),
          botUsageOwner: {
            kind: 'bot',
            botId: 'bot-a',
            chatSessionId: 'legacy-primary'
          }
        }
      })
    ])
    commit([row('session-c', { forkedFrom: fork('session-b') })])
    commit([], ['session-b'])
    commit([
      row('session-e', { forkedFrom: fork('session-d') }),
      row('session-d'),
      row('session-c', {
        conversationCommand: {
          command: 'clear',
          state: 'completed',
          phase: 'committed',
          operationId: 'clear',
          callerKey: 'host',
          replacementSessionId: 'session-d'
        }
      })
    ])
    commit([], ['session-c', 'session-d'])
    expect(
      db
        .prepare('SELECT bot_id,session_id FROM bot_budget_session_owners ORDER BY session_id')
        .all()
    ).toEqual([
      { bot_id: 'bot-a', session_id: 'session-b' },
      { bot_id: 'bot-a', session_id: 'session-c' },
      { bot_id: 'bot-a', session_id: 'session-d' },
      { bot_id: 'bot-a', session_id: 'session-e' }
    ])
    commit([
      row('session-f', {
        forkedFrom: {
          ...fork('missing-worker'),
          botUsageOwner: {
            kind: 'unknown',
            reason: 'worker',
            dispatchId: 'legacy',
            unmeteredSources: ['codex:late-thread']
          }
        }
      })
    ])
    commit([row('session-g', { forkedFrom: fork('session-f') })])
    commit([], ['session-f'])
    db.prepare(
      "INSERT INTO bot_budget_unavailable(bot_id,source_id,started_at,completed_at) VALUES('bot-b','dispatch:legacy',0,1)"
    ).run()
    db.prepare(
      "INSERT INTO bot_budget_sources VALUES('codex','late-thread','{}',1,'bot-c','admission')"
    ).run()
    expect(
      db
        .prepare(
          "SELECT bot_id FROM bot_budget_session_owners WHERE session_id='session-g' ORDER BY bot_id"
        )
        .all()
    ).toEqual([{ bot_id: 'bot-b' }, { bot_id: 'bot-c' }])
    db.prepare("INSERT INTO agent_session_records VALUES('bad-ancestor','{')").run()
    db.prepare("INSERT INTO bot_budget_session_owners VALUES('bot-d','bad-ancestor')").run()
    commit([row('session-h', { forkedFrom: fork('bad-ancestor') })])
    expect(
      db.prepare("SELECT bot_id FROM bot_budget_session_owners WHERE session_id='session-h'").get()
    ).toEqual({ bot_id: 'bot-d' })
    const before = Number(db.prepare('SELECT total_changes() AS n').get()?.n)
    commit([row('session-h', { forkedFrom: fork('bad-ancestor'), updatedAt: 3000 })])
    expect(Number(db.prepare('SELECT total_changes() AS n').get()?.n) - before).toBe(1)
  } finally {
    db.close()
  }
})
