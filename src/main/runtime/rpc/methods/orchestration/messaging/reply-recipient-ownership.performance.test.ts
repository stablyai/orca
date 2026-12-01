import { afterEach, describe, expect, it, vi } from 'vitest'
import { testOrcaSessionId } from '../../../../../../shared/agent-session/identity/orca-session-address-test-fixture'
import { formatOrcaSessionAddress } from '../../../../../../shared/agent-session/identity/orca-session-address'
import { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import { handleOwnsRunMailbox } from '../../../../orchestration/db/runs/run-coordinator-mail-routing'
import { selectBareRecipientOwner } from './recipient-owner-selection'
import { linkWorkerToQuestion } from '../worker/start/worker-question-link'

const REPLIER = testOrcaSessionId('9a1b2c3d-4e5f-4a6b-8c7d-0123456789ab')
const REPLIER_ADDR = formatOrcaSessionAddress(REPLIER)
const ASKER = testOrcaSessionId('8f0e1d2c-3b4a-4f5e-9d8c-fedcba987654')
const ASKER_ADDR = formatOrcaSessionAddress(ASKER)

const CLOSED = {
  ok: false as const,
  code: 'session_caller_not_live' as const,
  message: 'closed',
  warning: { code: 'recipient_unreachable' as const, recipient: ASKER_ADDR, message: 'closed' }
}

describe('reply recipient ownership and question link perf contracts', () => {
  const dbs: OrchestrationDb[] = []
  afterEach(() => {
    for (const db of dbs.splice(0)) {
      db.close()
    }
    vi.restoreAllMocks()
  })

  function seedRuns(db: OrchestrationDb, runCount: number, withHistoricalAsker = false): string {
    const insertRun = db.db.prepare(
      `INSERT INTO runs (id, objective, legacy, coordinator_orca_session_id, consumer_generation, coordinator_orca_session_id_generation)
       VALUES (?, 'work', 0, ?, 1, 1)`
    )
    const insertHandle = db.db.prepare(
      `INSERT INTO run_coordinator_handles (run_id, terminal_handle) VALUES (?, ?)`
    )
    let targetRunId = ''
    db.db.exec('BEGIN')
    for (let i = 0; i < runCount; i++) {
      const id = `run_${String(i).padStart(5, '0')}`
      insertRun.run(id, REPLIER)
      if (withHistoricalAsker) {
        insertHandle.run(id, ASKER_ADDR)
      }
      if (i === runCount - 1) {
        targetRunId = id
      }
    }
    db.db.exec('COMMIT')
    return targetRunId
  }

  function countRowsRead(db: OrchestrationDb, fn: () => void): number {
    const origPrepare = db.db.prepare.bind(db.db)
    let rowsReturned = 0
    const spy = vi.spyOn(db.db, 'prepare').mockImplementation((sql: string) => {
      const stmt = origPrepare(sql)
      const origGet = stmt.get.bind(stmt)
      const origAll = stmt.all.bind(stmt)
      stmt.get = (...args: Parameters<typeof origGet>) => {
        const row = origGet(...args)
        if (row !== undefined) {
          rowsReturned += 1
        }
        return row
      }
      stmt.all = (...args: Parameters<typeof origAll>) => {
        const rows = origAll(...args)
        rowsReturned += rows.length
        return rows
      }
      return stmt
    })
    try {
      fn()
      return rowsReturned
    } finally {
      spy.mockRestore()
    }
  }

  it('reads constant rows for reply ownership check at N=750 and 10N=7500 coordinated Runs', () => {
    const measure = (n: number) => {
      const db = new OrchestrationDb(':memory:')
      dbs.push(db)
      const targetRunId = seedRuns(db, n)
      const caller = { orcaSessionId: REPLIER, paneKey: null, terminalHandle: null }
      return countRowsRead(db, () => {
        expect(
          selectBareRecipientOwner({
            handle: ASKER_ADDR,
            senderRunId: targetRunId,
            boundRuns: () => [],
            dispatches: () => [],
            ownerRunIds: () => [targetRunId],
            chatRecipient: true,
            forReply: true,
            senderCoordinates: (runId) => db.coordinatesRun(caller, runId),
            hasOtherCoordinator: () => true,
            fallback: () => CLOSED
          })
        ).toEqual(CLOSED)
      })
    }
    expect(measure(750)).toBe(1)
    expect(measure(7_500)).toBe(1)
  })

  it('reads constant rows when refusing a closed chat or routing a handed-over worker reply at N=750 and 10N=7500 historical owners', () => {
    const measureRefusal = (n: number) => {
      const db = new OrchestrationDb(':memory:')
      dbs.push(db)
      seedRuns(db, n, true)
      return countRowsRead(db, () => {
        expect(
          selectBareRecipientOwner({
            handle: ASKER_ADDR,
            senderRunId: 'run_other',
            boundRuns: () => [{ id: 'run_bound' }],
            dispatches: () => [],
            ownerRunIds: () => db.getRunMailboxOwnerIdsForHandle(ASKER_ADDR, null),
            ownsRunId: (runId) => handleOwnsRunMailbox(db, ASKER_ADDR, runId, null),
            chatRecipient: true,
            forReply: true,
            senderCoordinates: () => false,
            hasOtherCoordinator: () => false,
            fallback: () => CLOSED
          })
        ).toEqual(CLOSED)
      })
    }
    expect(measureRefusal(750)).toBe(0)
    expect(measureRefusal(7_500)).toBe(0)

    const measureHandover = (n: number) => {
      const db = new OrchestrationDb(':memory:')
      dbs.push(db)
      const targetRunId = seedRuns(db, n, true)
      return countRowsRead(db, () => {
        expect(
          selectBareRecipientOwner({
            handle: ASKER_ADDR,
            senderRunId: targetRunId,
            boundRuns: () => [],
            dispatches: () => [],
            ownerRunIds: () => db.getRunMailboxOwnerIdsForHandle(ASKER_ADDR, null),
            ownsRunId: (runId) => handleOwnsRunMailbox(db, ASKER_ADDR, runId, null),
            chatRecipient: true,
            forReply: true,
            senderCoordinates: () => false,
            hasOtherCoordinator: () => true,
            fallback: () => CLOSED
          })
        ).toEqual({ ok: true, to: `run:${targetRunId}`, runId: targetRunId })
      })
    }
    expect(measureHandover(750)).toBe(1)
    expect(measureHandover(7_500)).toBe(1)
  })

  it('reads constant rows in linkWorkerToQuestion for unread untaken questions at N=750 and 10N=7500 caller Runs', () => {
    const measure = (n: number, useRunAddress: boolean) => {
      const db = new OrchestrationDb(':memory:')
      dbs.push(db)
      const targetRunId = seedRuns(db, n)
      const admitted = db.admitBotRequest({
        rootKey: 'root_perf',
        fromBotId: null,
        toBotId: 'bot_1',
        purpose: 'question',
        depth: 0,
        record: '{}',
        message: {
          from: ASKER_ADDR,
          to: useRunAddress ? `run:${targetRunId}` : REPLIER_ADDR,
          type: 'question',
          subject: 'Question',
          body: 'Body'
        }
      })
      if (admitted.kind !== 'sent') {
        throw new Error('Expected admitted bot request')
      }
      const msg = admitted.message
      const caller = {
        address: REPLIER_ADDR,
        orcaSessionId: REPLIER,
        paneKey: null,
        terminalHandle: null
      }
      return countRowsRead(db, () => {
        const res = linkWorkerToQuestion(db, msg.id, caller, false)
        expect(res).toMatchObject({ question: msg.id, linked: true })
      })
    }
    const directN = measure(750, false)
    const direct10N = measure(7_500, false)
    expect(directN).toBeLessThanOrEqual(6)
    expect(direct10N).toBe(directN)

    const runN = measure(750, true)
    const run10N = measure(7_500, true)
    expect(runN).toBeLessThanOrEqual(7)
    expect(run10N).toBe(runN)
  })
})
