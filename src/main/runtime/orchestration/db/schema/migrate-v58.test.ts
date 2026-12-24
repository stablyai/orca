import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import Database from '../../../../sqlite/sync-database'
import { testOrcaSessionId } from '../../../../../shared/agent-session/identity/orca-session-address-test-fixture'
import { OrchestrationDb } from '../orchestration-db'

describe('v58 dispatch creator answer delivery ids', () => {
  const directories: string[] = []
  afterEach(() => {
    for (const directory of directories.splice(0)) {
      rmSync(directory, { recursive: true, force: true })
    }
  })

  function seedWithoutColumn(stamp: number) {
    const directory = mkdtempSync(join(tmpdir(), 'orca-v58-'))
    directories.push(directory)
    const path = join(directory, 'orchestration.db')
    const coordinatorSessionId = testOrcaSessionId('00000001')
    const seeded = new OrchestrationDb(path)
    const run = seeded.createRun({
      objective: 'existing run',
      coordinatorHandle: null,
      coordinatorPaneKey: null,
      coordinatorOrcaSessionId: coordinatorSessionId
    })
    const task = seeded.createTask({ runId: run.id, spec: 'existing task' })
    const dispatch = seeded.createDispatchContext({
      taskId: task.id,
      assigneeHandle: 'worker_00000001',
      creator: {
        kind: 'session',
        orcaSessionId: coordinatorSessionId,
        turnSource: 'connector',
        answerDeliveryId: 'delivery-before-drop'
      },
      maxDepth: Number.MAX_SAFE_INTEGER
    })
    expect(dispatch.creator_answer_delivery_id).toBe('delivery-before-drop')
    seeded.close()

    const raw = new Database(path)
    raw.exec('ALTER TABLE dispatch_contexts DROP COLUMN creator_answer_delivery_id')
    raw.pragma(`user_version = ${stamp}`)
    raw.close()
    return { path, dispatchId: dispatch.id }
  }

  for (const stamp of [56, 57, 58]) {
    it(`adds creator_answer_delivery_id to a v${stamp}-stamped database lacking it, keeping its rows`, () => {
      const { path, dispatchId } = seedWithoutColumn(stamp)
      const db = new OrchestrationDb(path)
      try {
        expect(db.db.pragma('user_version', { simple: true })).toBe(58)
        const row = db.getDispatchContextById(dispatchId)
        expect(row?.creator_turn_source).toBe('connector')
        expect(row?.creator_answer_delivery_id).toBeNull()
      } finally {
        db.close()
      }
    })
  }

  it('tolerates creator_answer_delivery_id missing on a database stamped ahead without downgrading user_version', () => {
    const { path, dispatchId } = seedWithoutColumn(59)
    const db = new OrchestrationDb(path)
    try {
      expect(db.db.pragma('user_version', { simple: true })).toBe(59)
      const row = db.getDispatchContextById(dispatchId)
      expect(row?.creator_turn_source).toBe('connector')
      expect(row?.creator_answer_delivery_id).toBeNull()
    } finally {
      db.close()
    }
  })
})
