import { expect, it } from 'vitest'
import Database from '../../sqlite/sync-database'
import { ensureJournalBotBudgetSchema } from './database/journal-bot-budget-schema'
import { migrateJournalDomainSchema } from './journal-domain-schema'
import { recordBotBudgetCheckpoint } from './bot-budget-checkpoint-ledger'
import { recordBotBudgetCumulative, recordBotBudgetMeterState } from './bot-budget-usage-ledger'
import { settleBotBudgetTurn } from './bot-budget-turn-ownership'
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
