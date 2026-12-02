import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { OrchestrationDb } from '../orchestration-db'
import '../contract-constants'
import '../messages/mailbox-routing-page'
import '../dispatch-row-writer'
import '../attempt-outcome-projection'

const opened: { db: OrchestrationDb; dir: string }[] = []

afterEach(() => {
  for (const { db, dir } of opened.splice(0)) {
    db.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

function createDatabase(): OrchestrationDb {
  const dir = mkdtempSync(join(tmpdir(), 'orca-failed-dependency-'))
  const db = new OrchestrationDb(join(dir, 'orchestration.db'))
  opened.push({ db, dir })
  return db
}

describe('failed dependency blocking', () => {
  it('never leaves a dependent of a failed Task pending, and releases it when the Task is retried', () => {
    const db = createDatabase()
    const run = 'run_legacy_local'
    const root = db.createTask({ runId: run, spec: 'settle the API contract' })
    const middle = db.createTask({ runId: run, spec: 'backend call sites', deps: [root.id] })
    const leaf = db.createTask({ runId: run, spec: 'UI flow', deps: [middle.id] })
    db.updateTaskStatus(leaf.id, 'pending', 'notes kept across the block')

    db.updateTaskStatus(root.id, 'failed', 'no repo access')

    expect(db.getTask(middle.id)?.status).toBe('blocked')
    expect(db.getTask(leaf.id)?.status).toBe('blocked')
    expect(JSON.parse(db.getTask(leaf.id)?.result ?? 'null')).toEqual({
      reason: 'dependency_failed',
      dependency: root.id,
      previousResult: 'notes kept across the block'
    })
    const late = db.createTask({ runId: run, spec: 'test gaps', deps: [middle.id] })
    expect(late.status).toBe('blocked')

    db.updateTaskStatus(root.id, 'ready')

    expect(db.getTask(middle.id)?.status).toBe('pending')
    expect(db.getTask(leaf.id)?.status).toBe('pending')
    expect(db.getTask(leaf.id)?.result).toBe('notes kept across the block')
    expect(db.getTask(late.id)?.status).toBe('pending')

    db.updateTaskStatus(root.id, 'completed', 'contract settled')

    expect(db.getTask(middle.id)?.status).toBe('ready')
    expect(db.getTask(leaf.id)?.status).toBe('pending')
  })
})
