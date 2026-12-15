import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { OrchestrationDb } from '../orchestration-db'
import { readRunMailboxWakePolicy } from './run-mailbox-wake-policy'

const run = { objective: 'compile', coordinatorHandle: null, coordinatorPaneKey: null }
const wakePolicy = { wakeEvery: 4, wakeDeadlineMs: 60_000 }

it('opens an existing database without a policy table, retaining per-Run overrides across restart', () => {
  const dir = mkdtempSync(join(tmpdir(), 'orca-mail-wake-'))
  const path = join(dir, 'db.sqlite')
  let db = new OrchestrationDb(path)
  try {
    const previous = db.createRun(run)
    db.db.exec(
      'DROP TRIGGER trg_runs_forget_mailbox_wake_policy; DROP TABLE run_mailbox_wake_policy;'
    )
    db.close()
    db = new OrchestrationDb(path)
    const configured = db.createRun({ ...run, wakePolicy })
    db.close()
    db = new OrchestrationDb(path)
    expect(readRunMailboxWakePolicy(db, previous.id)).toBeUndefined()
    expect(readRunMailboxWakePolicy(db, configured.id)).toEqual(wakePolicy)
    db.db.prepare('DELETE FROM runs WHERE id = ?').run(configured.id)
    expect(readRunMailboxWakePolicy(db, configured.id)).toBeUndefined()
  } finally {
    db.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

it('rolls back the Run when saving the policy fails', () => {
  const db = new OrchestrationDb(':memory:')
  try {
    db.db.exec(
      "CREATE TRIGGER reject_policy BEFORE INSERT ON run_mailbox_wake_policy BEGIN SELECT RAISE(ABORT, 'policy unavailable'); END"
    )
    expect(() => db.createRun({ ...run, wakePolicy })).toThrow(/policy unavailable/)
    expect(db.db.prepare('SELECT id FROM runs WHERE objective = ?').all(run.objective)).toEqual([])
    const ordinary = db.createRun(run)
    expect(readRunMailboxWakePolicy(db, ordinary.id)).toBeUndefined()
  } finally {
    db.close()
  }
})
