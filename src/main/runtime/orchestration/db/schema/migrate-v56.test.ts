import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import Database from '../../../../sqlite/sync-database'
import { OrchestrationDb } from '../orchestration-db'

describe('v56 worker terminal boot ids', () => {
  const directories: string[] = []
  afterEach(() => {
    for (const directory of directories.splice(0)) {
      rmSync(directory, { recursive: true, force: true })
    }
  })

  // A v56 stamp without the column is a build skew: it must resume at v55, not trust the stamp.
  for (const stamp of [55, 56]) {
    it(`adds process_boot_id to a v${stamp}-stamped database lacking it, keeping its rows unstamped`, () => {
      const directory = mkdtempSync(join(tmpdir(), 'orca-v56-'))
      directories.push(directory)
      const path = join(directory, 'orchestration.db')
      new OrchestrationDb(path).close()
      const raw = new Database(path)
      raw.exec(`INSERT INTO worker_terminal_resources
        (id, origin_dispatch_id, owner_dispatch_id, terminal_handle, process_incarnation)
        VALUES ('wtr_old', 'ctx_old', 'ctx_old', 'term_old', 'pty-1:11111111-1111-4111-8111-111111111111')`)
      raw.exec('ALTER TABLE worker_terminal_resources DROP COLUMN process_boot_id')
      raw.pragma(`user_version = ${stamp}`)
      raw.close()

      const db = new OrchestrationDb(path)
      try {
        expect(db.db.pragma('user_version', { simple: true })).toBe(56)
        expect(
          db.db
            .prepare(
              `SELECT terminal_handle, process_boot_id FROM worker_terminal_resources WHERE id = 'wtr_old'`
            )
            .get()
        ).toEqual({ terminal_handle: 'term_old', process_boot_id: null })
      } finally {
        db.close()
      }
    })
  }
})
