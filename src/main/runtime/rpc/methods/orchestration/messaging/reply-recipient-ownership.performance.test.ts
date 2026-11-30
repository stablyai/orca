import { afterEach, describe, expect, it, vi } from 'vitest'
import { testOrcaSessionId } from '../../../../../../shared/agent-session/identity/orca-session-address-test-fixture'
import { formatOrcaSessionAddress } from '../../../../../../shared/agent-session/identity/orca-session-address'
import { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import { selectBareRecipientOwner } from './recipient-owner-selection'

const REPLIER = testOrcaSessionId('9a1b2c3d-4e5f-4a6b-8c7d-0123456789ab')
const ASKER = testOrcaSessionId('8f0e1d2c-3b4a-4f5e-9d8c-fedcba987654')
const ASKER_ADDR = formatOrcaSessionAddress(ASKER)

describe('reply recipient ownership perf contract', () => {
  const dbs: OrchestrationDb[] = []
  afterEach(() => {
    for (const db of dbs.splice(0)) {
      db.close()
    }
  })

  function measureRowsRead(runCount: number): number {
    const db = new OrchestrationDb(':memory:')
    dbs.push(db)
    const insertRun = db.db.prepare(
      `INSERT INTO runs (id, objective, legacy, coordinator_orca_session_id, consumer_generation, coordinator_orca_session_id_generation)
       VALUES (?, 'work', 0, ?, 1, 1)`
    )
    let targetRunId = ''
    db.db.exec('BEGIN')
    for (let i = 0; i < runCount; i++) {
      const id = `run_${String(i).padStart(5, '0')}`
      insertRun.run(id, REPLIER)
      if (i === runCount - 1) {
        targetRunId = id
      }
    }
    db.db.exec('COMMIT')

    const caller = { orcaSessionId: REPLIER, paneKey: null, terminalHandle: null }
    const origPrepare = db.db.prepare.bind(db.db)
    let rowsReturned = 0
    vi.spyOn(db.db, 'prepare').mockImplementation((sql: string) => {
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

    const closed = {
      ok: false as const,
      code: 'session_caller_not_live' as const,
      message: 'closed',
      warning: { code: 'recipient_unreachable' as const, recipient: ASKER_ADDR, message: 'closed' }
    }
    const resolution = selectBareRecipientOwner({
      handle: ASKER_ADDR,
      senderRunId: targetRunId,
      boundRuns: () => [],
      dispatches: () => [],
      ownerRunIds: () => [targetRunId],
      chatRecipient: true,
      forReply: true,
      senderCoordinates: (runId) => db.coordinatesRun(caller, runId),
      hasOtherCoordinator: () => true,
      fallback: () => closed
    })
    expect(resolution).toEqual(closed)
    return rowsReturned
  }

  it('reads a constant number of rows at N=750 and 10N=7500 coordinated Runs', () => {
    const atN = measureRowsRead(750)
    const at10N = measureRowsRead(7_500)
    expect(atN).toBe(1)
    expect(at10N).toBe(1)
  })
})
