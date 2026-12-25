import { expect, it } from 'vitest'
import Database from '../../sqlite/sync-database'
import { ensureJournalBotBudgetSchema } from './database/journal-bot-budget-schema'
import { migrateJournalDomainSchema } from './database/journal-domain-schema'
import { recordBotBudgetCheckpoint } from './bot-budget-checkpoint-ledger'
import { settleBotBudgetTurn, settleBotBudgetAcceptedSteer } from './bot-budget-turn-ownership'
import { readBotBudgetStatus, writeBotBudgetPolicy } from './bot-budget-policy'
import { agentJournalSubmissionKey } from '../../../shared/agent-session/journal/agent-session-journal-item-key'

it('settles accepted same-bot steers with their answering turn without charging its usage twice', () => {
  const db = new Database(':memory:')
  const now = Date.parse('2026-03-08T12:00:00Z')
  ensureJournalBotBudgetSchema(db, 0)
  migrateJournalDomainSchema(db)
  db.exec('BEGIN IMMEDIATE')
  try {
    const insert = db.prepare(`INSERT INTO bot_budget_admissions
      (id,bot_id,session_id,epoch,input_item_id,sequence,admitted_at,provider,model,fence)
      VALUES(?,'bot','chat','epoch',?,?,?,'claude','claude-sonnet-4-6',1)`)
    insert.run('a', agentJournalSubmissionKey('a'), 1, now)
    insert.run('b', agentJournalSubmissionKey('b'), 3, now + 1)
    db.prepare(`INSERT INTO journal_items
      (session_id,epoch,item_id,ordinal,revision,sequence,sequence_index,owner_fence,root,opener_item_id,payload_json)
      VALUES('chat','epoch','turn',1,0,2,0,1,1,?,'{}')`).run(agentJournalSubmissionKey('a'))
    db.prepare(`INSERT INTO journal_submission_attempts
      (session_id,epoch,message_id,attempt_sequence,attempt_index,current,item_id,ordinal,submitted_at,accepted_sequence,
      steer_turn_item_id,fingerprint,dispatch_state,payload_json)
      VALUES('chat','epoch','b',3,0,1,?,2,?,4,'turn','b','accepted','{}')`).run(
      agentJournalSubmissionKey('b'),
      now + 1
    )
    const target = { sessionId: 'chat', epoch: 'epoch' }
    const item = {
      itemId: 'turn',
      revision: 1,
      sequence: 5,
      observedAt: now + 2,
      body: {
        kind: 'turn' as const,
        turnId: 'native',
        state: 'completed' as const,
        completedAt: now + 2
      }
    }
    settleBotBudgetTurn(db, target, item)
    expect(db.prepare('SELECT completed_at FROM bot_budget_admissions ORDER BY id').all()).toEqual([
      { completed_at: null },
      { completed_at: null }
    ])
    recordBotBudgetCheckpoint(
      db,
      { id: 'a', botId: 'bot', provider: 'claude', model: 'claude-sonnet-4-6' },
      {
        provider: 'claude',
        mode: 'checkpoint',
        sourceId: 'claude:source',
        eventId: 'result',
        turnItemId: 'turn',
        occurredAt: now + 2,
        model: 'claude-sonnet-4-6',
        costMicrousd: 100,
        resultIndex: 0,
        complete: true,
        sourceStartsAtZero: true
      }
    )
    settleBotBudgetTurn(db, target, item)
    settleBotBudgetTurn(db, target, item)
    expect(
      db
        .prepare('SELECT id,metering_complete,completed_at FROM bot_budget_admissions ORDER BY id')
        .all()
    ).toEqual([
      { id: 'a', metering_complete: 1, completed_at: now + 2 },
      { id: 'b', metering_complete: 1, completed_at: now + 2 }
    ])
    insert.run('c', agentJournalSubmissionKey('c'), 4, now + 1)
    db.prepare(`INSERT INTO journal_submission_attempts
      (session_id,epoch,message_id,attempt_sequence,attempt_index,current,item_id,ordinal,submitted_at,accepted_sequence,
      steer_turn_item_id,fingerprint,dispatch_state,payload_json)
      VALUES('chat','epoch','c',4,0,1,?,3,?,6,'turn','c','accepted','{}')`).run(
      agentJournalSubmissionKey('c'),
      now + 1
    )
    db.prepare("UPDATE journal_items SET turn_completed_at=? WHERE item_id='turn'").run(now + 2)
    settleBotBudgetAcceptedSteer(db, target, {
      dispatchState: 'accepted',
      answeredInTurn: { via: 'steer', turnItemId: 'turn' }
    })
    expect(
      db
        .prepare("SELECT metering_complete,completed_at FROM bot_budget_admissions WHERE id='c'")
        .get()
    ).toEqual({ metering_complete: 1, completed_at: now + 2 })
    writeBotBudgetPolicy(
      db,
      {
        botId: 'bot',
        enabled: true,
        limitMicrousd: 1_000_000,
        timezone: 'UTC',
        expectedRevision: 0
      },
      now + 3
    )
    expect(readBotBudgetStatus(db, 'bot', now + 3)).toMatchObject({
      reason: 'available',
      usedMicrousd: 100,
      incompleteTurns: 0
    })
  } finally {
    db.exec('ROLLBACK')
    db.close()
  }
})
