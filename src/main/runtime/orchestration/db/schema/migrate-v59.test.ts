import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import Database from '../../../../sqlite/sync-database'
import { OrchestrationDb } from '../orchestration-db'
import { hasColumn } from './schema-column-probes'

describe('v59 task agent kind', () => {
  const directories: string[] = []
  afterEach(() => {
    for (const directory of directories.splice(0)) {
      rmSync(directory, { recursive: true, force: true })
    }
  })

  for (const stamp of [58, 59]) {
    it(`adds tasks.kind to a v${stamp}-stamped database lacking it, keeping its rows`, () => {
      const directory = mkdtempSync(join(tmpdir(), 'orca-v59-'))
      directories.push(directory)
      const path = join(directory, 'orchestration.db')
      const seeded = new OrchestrationDb(path)
      const run = seeded.runs.createRun({
        objective: 'existing run',
        coordinatorHandle: null,
        coordinatorPaneKey: null
      })
      const task = seeded.tasks.createTask({ runId: run.id, spec: 'existing task' })
      seeded.close()

      const raw = new Database(path)
      raw.exec(`
        DROP TRIGGER IF EXISTS trg_peer_run_mail_insert;
        DROP TRIGGER IF EXISTS trg_peer_run_mail_reroute;
        DROP TRIGGER IF EXISTS trg_peer_run_mail_rewrite;
        DROP TRIGGER IF EXISTS trg_peer_run_dispatch_insert;
        DROP TRIGGER IF EXISTS trg_peer_run_dispatch_status;
        DROP TRIGGER IF EXISTS trg_peer_run_dispatch_progress;
        DROP TRIGGER IF EXISTS trg_peer_run_worker_state;
        DROP TRIGGER IF EXISTS trg_peer_run_task_status;
        DROP TRIGGER IF EXISTS trg_peer_run_correction;
        DROP VIEW IF EXISTS peer_run_dispatch_state
      `)
      raw.exec('ALTER TABLE tasks DROP COLUMN kind')
      raw.pragma(`user_version = ${stamp}`)
      raw.close()

      const db = new OrchestrationDb(path)
      try {
        expect(db.db.pragma('user_version', { simple: true })).toBe(59)
        expect(hasColumn(db.db, 'tasks', 'kind')).toBe(true)
        expect(db.tasks.getTask(task.id)).toMatchObject({ spec: 'existing task', kind: null })
        expect(
          db.tasks.createTask({ runId: run.id, spec: 'review the fix', kind: 'reviewer' }).kind
        ).toBe('reviewer')
      } finally {
        db.close()
      }
    })
  }
})
