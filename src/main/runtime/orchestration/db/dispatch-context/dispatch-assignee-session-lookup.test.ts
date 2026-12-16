import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { OrchestrationDb } from '../orchestration-db'
import '../contract-constants'
import '../messages/mailbox-routing-page'
import '../dispatch-row-writer'
import '../attempt-outcome-projection'
import { createRootDispatch } from '../root-dispatch-test-fixture'

const SESSION = '11111111-1111-4111-8111-111111111111'
const dirs: string[] = []
const dbs: OrchestrationDb[] = []

afterEach(() => {
  dbs.splice(0).forEach((db) => db.close())
  dirs.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true }))
})

describe('getDispatchIdForAssigneeSession', () => {
  it('returns the newest Dispatch id for an assignee session, and null for an unknown one', () => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-assignee-session-'))
    dirs.push(dir)
    const db = new OrchestrationDb(join(dir, 'orchestration.db'))
    dbs.push(db)
    const first = db.createTask({ runId: 'run_legacy_local', spec: 'first' })
    const second = db.createTask({ runId: 'run_legacy_local', spec: 'second' })
    const older = createRootDispatch(db, first.id, 'term_a')
    const newer = createRootDispatch(db, second.id, 'term_b')
    const bind = db.db.prepare(
      'UPDATE dispatch_contexts SET assignee_orca_session_id = ? WHERE id = ?'
    )
    bind.run(SESSION, older.id)
    bind.run(SESSION, newer.id)

    expect(db.getDispatchIdForAssigneeSession(SESSION)).toBe(newer.id)
    expect(db.getDispatchIdForAssigneeSession('22222222-2222-4222-8222-222222222222')).toBeNull()
  })
})
