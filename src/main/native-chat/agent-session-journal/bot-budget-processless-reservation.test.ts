import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import Database from '../../sqlite/sync-database'
import { ensureJournalBotBudgetSchema } from './database/journal-bot-budget-schema'
import { migrateJournalDomainSchema } from './database/journal-domain-schema'
import { applyJournalWriterStoreEffect } from './writing/journal-writer-store-effect'
import { recordBotBudgetUnavailable } from './bot-budget-policy'
import {
  agentSessionLeaseFixture,
  agentSessionRecordFixture
} from '../../../shared/agent-session/lifecycle/records/agent-session-record.test-fixture'
import { encodeAgentSessionRecord } from '../../../shared/agent-session/lifecycle/records/agent-session-record-stored-form'
import { agentSessionOperationKey } from '../../../shared/agent-session/lifecycle/operations/agent-session-operation-ledger'

it('atomically settles only proven processless reservation coverage and persists unknown outcomes untouched', () => {
  const directory = mkdtempSync(join(tmpdir(), 'orca-budget-processless-'))
  const file = join(directory, 'journal.sqlite')
  const now = Date.parse('2026-12-09T12:00:00Z')
  let db = new Database(file)
  const transaction = (run: () => void) => {
    db.exec('BEGIN IMMEDIATE')
    try {
      run()
      db.exec('COMMIT')
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
  }
  const seed = (sessionId: string, digit: string) => {
    const operationId = `${now}-${digit.repeat(32)}`
    const record = agentSessionRecordFixture(
      agentSessionLeaseFixture({
        sessionId,
        runtimeFence: 1,
        claimStatus: 'reserved',
        handoffStage: 'new-owner-proving',
        handoffOperationId: operationId,
        ownerProcess: null,
        reservedSpawnToken: 'spawn',
        provenHandleLinkId: null
      })
    )
    db.prepare('INSERT INTO agent_session_records(session_id,record_json) VALUES(?,?)').run(
      sessionId,
      JSON.stringify(encodeAgentSessionRecord(record))
    )
    db.prepare('INSERT INTO agent_session_operations(operation_key,row_json) VALUES(?,?)').run(
      agentSessionOperationKey('owner', operationId),
      JSON.stringify({
        callerKey: 'owner',
        operationId,
        fingerprint: 'request',
        operationTimestamp: now,
        recordedAt: now,
        expiresAt: now + 86_400_000,
        outcome: { status: 'pending' }
      })
    )
    recordBotBudgetUnavailable(db, {
      botId: 'bot',
      sourceId: `structured-session:${sessionId}`,
      incarnation: '1',
      now,
      active: true
    })
    return operationId
  }
  const settle = (sessionId: string, operationId: string, exitProof: 'processless' | 'unproven') =>
    applyJournalWriterStoreEffect(db, {
      kind: 'store',
      mutation: {
        input: {
          kind: 'command',
          command: {
            kind: 'failed-acquisition',
            attached: false,
            args: {
              sessionId,
              fence: 1,
              spawnToken: 'spawn',
              callerKey: 'owner',
              operationId,
              outcome: { status: 'failed', code: 'agent_session_operation_invalid' },
              exitProof,
              now: now + 3
            }
          }
        }
      }
    })
  const lease = (sessionId: string) =>
    JSON.parse(
      String(
        db
          .prepare('SELECT record_json FROM agent_session_records WHERE session_id=?')
          .get(sessionId)?.record_json
      )
    ).lease
  try {
    ensureJournalBotBudgetSchema(db, 0)
    migrateJournalDomainSchema(db)
    let operationId = ''
    let unknownId = ''
    transaction(() => {
      operationId = seed('processless-session', '1')
      unknownId = seed('unknown-session', '2')
      recordBotBudgetUnavailable(db, {
        botId: 'bot',
        sourceId: 'structured-session:processless-session',
        incarnation: '2',
        now: now + 1,
        active: true
      })
    })
    db.exec(`CREATE TRIGGER reject_processless_cleanup BEFORE UPDATE ON bot_budget_unavailable_history
      WHEN NEW.completed_at=NEW.started_at BEGIN SELECT RAISE(ABORT,'temporary cleanup failure'); END`)
    expect(() =>
      transaction(() => {
        settle('processless-session', operationId, 'processless')
      })
    ).toThrow('temporary cleanup failure')
    expect(lease('processless-session')).toMatchObject({
      claimStatus: 'reserved',
      handoffStage: 'new-owner-proving',
      runtimeFence: 1
    })
    expect(
      db
        .prepare(
          "SELECT completed_at FROM bot_budget_unavailable_history WHERE source_id='structured-session:processless-session'"
        )
        .get()
    ).toEqual({ completed_at: null })
    db.exec('DROP TRIGGER reject_processless_cleanup')
    transaction(() => {
      settle('processless-session', operationId, 'processless')
      settle('unknown-session', unknownId, 'unproven')
    })
    db.close()
    db = new Database(file)
    expect(lease('processless-session')).toMatchObject({
      claimStatus: 'released',
      handoffStage: null,
      runtimeFence: 2,
      deathEvidence: { kind: 'pid-absent', ownerFence: 1 }
    })
    expect(
      db
        .prepare(
          "SELECT incarnation,started_at,completed_at FROM bot_budget_unavailable_history WHERE source_id='structured-session:processless-session'"
        )
        .get()
    ).toEqual({ incarnation: '1', started_at: now, completed_at: now })
    expect(
      db
        .prepare(
          "SELECT incarnation,completed_at FROM bot_budget_unavailable WHERE source_id='structured-session:processless-session'"
        )
        .get()
    ).toEqual({ incarnation: '2', completed_at: null })
    expect(lease('unknown-session')).toMatchObject({ claimStatus: 'released', deathEvidence: null })
    expect(
      db
        .prepare(
          "SELECT completed_at FROM bot_budget_unavailable WHERE source_id='structured-session:unknown-session'"
        )
        .get()
    ).toEqual({ completed_at: null })
  } finally {
    db.close()
    rmSync(directory, { recursive: true, force: true })
  }
})
