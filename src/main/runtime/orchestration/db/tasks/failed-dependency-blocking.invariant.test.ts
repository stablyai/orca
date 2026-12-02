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

  it('releases Tasks behind a blocked Task that is completed by hand', () => {
    const db = createDatabase()
    const run = 'run_legacy_local'
    const root = db.createTask({ runId: run, spec: 'settle the API contract' })
    const middle = db.createTask({ runId: run, spec: 'backend call sites', deps: [root.id] })
    const leaf = db.createTask({ runId: run, spec: 'UI flow', deps: [middle.id] })
    db.updateTaskStatus(root.id, 'failed', 'no repo access')

    db.updateTaskStatus(middle.id, 'completed', 'done by hand')

    expect(db.getTask(leaf.id)?.status).toBe('ready')
  })

  it('handles a Task reached by two paths and keeps its recorded cause failed', () => {
    const db = createDatabase()
    const run = 'run_legacy_local'
    const a = db.createTask({ runId: run, spec: 'contract' })
    const b = db.createTask({ runId: run, spec: 'schema' })
    const viaA = db.createTask({ runId: run, spec: 'backend', deps: [a.id] })
    const diamond = db.createTask({
      runId: run,
      spec: 'UI flow',
      deps: [a.id, viaA.id, b.id, a.id]
    })

    db.updateTaskStatus(a.id, 'failed', 'no repo access')
    db.updateTaskStatus(b.id, 'failed', 'no schema')

    expect(db.getTask(viaA.id)?.status).toBe('blocked')
    expect(db.getTask(diamond.id)?.status).toBe('blocked')

    db.updateTaskStatus(a.id, 'ready')

    expect(db.getTask(viaA.id)?.status).toBe('pending')
    expect(db.getTask(diamond.id)?.status).toBe('blocked')
    expect(JSON.parse(db.getTask(diamond.id)?.result ?? 'null')).toMatchObject({
      dependency: b.id
    })

    db.updateTaskStatus(b.id, 'ready')

    expect(db.getTask(diamond.id)?.status).toBe('pending')
    expect(db.getTask(diamond.id)?.result).toBeNull()
  })
})
