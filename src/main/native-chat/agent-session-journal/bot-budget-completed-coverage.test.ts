import { expect, it } from 'vitest'
import Database from '../../sqlite/sync-database'
import { ensureJournalBotBudgetSchema } from './database/journal-bot-budget-schema'
import { migrateJournalDomainSchema } from './database/journal-domain-schema'
import { recordBotBudgetCheckpoint } from './bot-budget-checkpoint-ledger'
import { recordBotBudgetCumulative, recordBotBudgetMeterState } from './bot-budget-usage-ledger'
import { settleBotBudgetTurn, settleBotBudgetUnstartedAdmission } from './bot-budget-turn-ownership'
import { botBudgetSubmissionStatus } from './bot-budget-admission'
import { readBotBudgetStatus, writeBotBudgetPolicy } from './bot-budget-policy'
import { agentJournalSubmissionKey } from '../../../shared/agent-session/journal/agent-session-journal-item-key'

it('bounds unpriced completed-source debt to its day while unfinished coverage carries across midnight', () => {
  const now = Date.parse('2026-03-08T12:00:00Z')
  const tomorrow = Date.parse('2026-03-09T12:00:00Z')
  for (const provider of ['claude', 'codex'] as const) {
    for (const complete of [false, true]) {
      const db = new Database(':memory:')
      ensureJournalBotBudgetSchema(db, 0)
      migrateJournalDomainSchema(db)
      db.exec('BEGIN IMMEDIATE')
      try {
        writeBotBudgetPolicy(
          db,
          {
            botId: 'bot',
            enabled: true,
            limitMicrousd: 1_000_000,
            timezone: 'UTC',
            expectedRevision: 0
          },
          now
        )
        const input = agentJournalSubmissionKey('input')
        db.prepare(`INSERT INTO bot_budget_admissions
          (id,bot_id,session_id,epoch,input_item_id,sequence,admitted_at,provider,model,fence)
          VALUES('a','bot','chat','epoch',?,1,?,?,NULL,1)`).run(input, now, provider)
        db.prepare(`INSERT INTO journal_items
          (session_id,epoch,item_id,ordinal,revision,sequence,sequence_index,owner_fence,root,opener_item_id,payload_json)
          VALUES('chat','epoch','turn',1,0,2,0,1,1,?,'{}')`).run(input)
        const admission = { id: 'a', botId: 'bot', provider, model: null }
        const observation = {
          provider,
          sourceId: 'resumed',
          eventId: 'first',
          turnItemId: 'turn',
          occurredAt: now,
          model: null
        }
        if (provider === 'claude') {
          recordBotBudgetCheckpoint(db, admission, {
            ...observation,
            mode: 'checkpoint',
            costMicrousd: 100,
            resultIndex: 12,
            complete
          })
        } else {
          const tokens = { input: 100, cachedInput: 0, cacheWrite: 0, cacheWrite1h: 0, output: 1 }
          recordBotBudgetCumulative(db, admission, {
            ...observation,
            mode: 'cumulative',
            tokens,
            lastTokens: tokens,
            complete: false
          })
          if (complete) {
            recordBotBudgetCumulative(db, admission, {
              ...observation,
              mode: 'cumulative',
              eventId: 'unpriced-advance',
              tokens: { ...tokens, input: 250 },
              lastTokens: { ...tokens, input: 100, output: 0 },
              complete: false,
              occurredAt: now + 1
            })
            recordBotBudgetMeterState(db, admission, {
              ...observation,
              mode: 'complete',
              eventId: 'ended'
            })
          }
        }
        settleBotBudgetTurn(
          db,
          { sessionId: 'chat', epoch: 'epoch' },
          {
            itemId: 'turn',
            revision: 1,
            sequence: 3,
            observedAt: now + 1,
            body: { kind: 'turn', turnId: 'native-turn', state: 'completed', completedAt: now + 1 }
          }
        )
        expect(
          db
            .prepare('SELECT unavailable,metering_complete,completed_at FROM bot_budget_admissions')
            .get()
        ).toEqual({
          unavailable: 1,
          metering_complete: Number(complete),
          completed_at: complete ? now + 1 : null
        })
        expect(readBotBudgetStatus(db, 'bot', now + 2).reason).toBe('accounting_unavailable')
        expect(readBotBudgetStatus(db, 'bot', tomorrow).reason).toBe(
          complete ? 'available' : 'accounting_unavailable'
        )
        if (provider === 'codex' && !complete) {
          const tokens = { input: 90, cachedInput: 0, cacheWrite: 0, cacheWrite1h: 0, output: 1 }
          recordBotBudgetCumulative(db, admission, {
            ...observation,
            mode: 'cumulative',
            eventId: 'regressed',
            tokens,
            lastTokens: tokens,
            complete: false,
            occurredAt: now + 3
          })
          recordBotBudgetMeterState(db, admission, {
            ...observation,
            mode: 'complete',
            eventId: 'regressed-ended',
            occurredAt: now + 4
          })
          expect(db.prepare('SELECT metering_complete FROM bot_budget_admissions').get()).toEqual({
            metering_complete: 0
          })
        }
      } finally {
        db.exec('ROLLBACK')
        db.close()
      }
    }
  }
})

it('retains disabled unsupported-source debt after a priced complete result and clears proven no-effect attempts', () => {
  const db = new Database(':memory:')
  const now = Date.parse('2026-03-08T12:00:00Z')
  const target = { sessionId: 'chat', epoch: 'epoch' }
  ensureJournalBotBudgetSchema(db, 0)
  migrateJournalDomainSchema(db)
  db.exec('BEGIN IMMEDIATE')
  try {
    const policy = {
      botId: 'bot',
      enabled: false,
      limitMicrousd: 1_000_000,
      timezone: 'UTC',
      expectedRevision: 0
    }
    writeBotBudgetPolicy(db, policy, now)
    const insert = db.prepare(`INSERT INTO bot_budget_admissions
      (id,bot_id,session_id,epoch,input_item_id,sequence,admitted_at,provider,model,fence)
      VALUES(?,'bot','chat','epoch',?,?,?,'claude','claude-sonnet-4-6',1)`)
    insert.run('a', agentJournalSubmissionKey('input'), 1, now)
    expect(botBudgetSubmissionStatus(db, target, 'input', now, null)?.reason).toBe('disabled')
    db.prepare(`INSERT INTO journal_items
      (session_id,epoch,item_id,ordinal,revision,sequence,sequence_index,owner_fence,root,opener_item_id,payload_json)
      VALUES('chat','epoch','turn',1,0,2,0,1,1,?,'{}')`).run(agentJournalSubmissionKey('input'))
    recordBotBudgetCheckpoint(
      db,
      { id: 'a', botId: 'bot', provider: 'claude', model: 'claude-sonnet-4-6' },
      {
        provider: 'claude',
        mode: 'checkpoint',
        sourceId: 'claude:custom',
        eventId: 'result',
        turnItemId: 'turn',
        occurredAt: now,
        model: 'claude-sonnet-4-6',
        costMicrousd: 100,
        resultIndex: 0,
        complete: true,
        sourceStartsAtZero: true
      }
    )
    settleBotBudgetTurn(db, target, {
      itemId: 'turn',
      revision: 1,
      sequence: 3,
      observedAt: now + 1,
      body: { kind: 'turn', turnId: 'native', state: 'completed', completedAt: now + 1 }
    })
    writeBotBudgetPolicy(db, { ...policy, enabled: true, expectedRevision: 1 }, now + 2)
    expect(readBotBudgetStatus(db, 'bot', now + 2).reason).toBe('accounting_unavailable')
    expect(readBotBudgetStatus(db, 'bot', Date.parse('2026-03-09T12:00:00Z')).reason).toBe(
      'available'
    )
    writeBotBudgetPolicy(db, { ...policy, expectedRevision: 2 }, now + 3)
    insert.run('b', agentJournalSubmissionKey('no-effect'), 4, now + 3)
    botBudgetSubmissionStatus(db, target, 'no-effect', now + 3, null)
    settleBotBudgetUnstartedAdmission(db, target, 'no-effect', now + 4, true)
    expect(
      db
        .prepare("SELECT unavailable,metering_complete FROM bot_budget_admissions WHERE id='b'")
        .get()
    ).toEqual({ unavailable: 0, metering_complete: 1 })
  } finally {
    db.exec('ROLLBACK')
    db.close()
  }
})
