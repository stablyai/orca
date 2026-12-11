import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import Database from '../../../../sqlite/sync-database'
import { OrchestrationDb } from '../orchestration-db'

describe('v57 decision gate resolvers', () => {
  const directories: string[] = []
  afterEach(() => {
    for (const directory of directories.splice(0)) {
      rmSync(directory, { recursive: true, force: true })
    }
  })

  // A stamp without the column is a build skew: it must add resolved_by and keep the old row.
  for (const stamp of [56, 57]) {
    it(`adds resolved_by to a v${stamp}-stamped database lacking it, leaving the row unstamped`, () => {
      const directory = mkdtempSync(join(tmpdir(), 'orca-v57-'))
      directories.push(directory)
      const path = join(directory, 'orchestration.db')
      const seeded = new OrchestrationDb(path)
      seeded.db
        .prepare(
          `INSERT INTO decision_gates (id, run_id, task_id, question, status, resolution)
           VALUES ('gate_old', 'run_old', 'task_old', 'Ship?', 'resolved', 'yes')`
        )
        .run()
      seeded.close()
      const raw = new Database(path)
      raw.exec('ALTER TABLE decision_gates DROP COLUMN resolved_by')
      raw.pragma(`user_version = ${stamp}`)
      raw.close()

      const db = new OrchestrationDb(path)
      try {
        expect(db.db.pragma('user_version', { simple: true })).toBe(57)
        expect(db.hasColumn('decision_gates', 'resolved_by')).toBe(true)
        expect(
          db.db
            .prepare(
              `SELECT status, resolution, resolved_by FROM decision_gates WHERE id = 'gate_old'`
            )
            .get()
        ).toEqual({ status: 'resolved', resolution: 'yes', resolved_by: null })
      } finally {
        db.close()
      }
    })
  }
})
