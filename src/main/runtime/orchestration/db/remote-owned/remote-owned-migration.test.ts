import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import Database from '../../../../sqlite/sync-database'
import { OrchestrationDb } from '../orchestration-db'

function hasIndex(db: OrchestrationDb, name: string): boolean {
  return (
    db.db.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'index' AND name = ?`).get(name) !==
    undefined
  )
}

describe('remote_placements and remote_dispatches migration', () => {
  const dirs: string[] = []
  afterEach(() => {
    while (dirs.length > 0) {
      rmSync(dirs.pop()!, { recursive: true, force: true })
    }
  })

  it('migrates a pre-migration database without origin_ref or follow_up_of_dispatch_id and is idempotent', () => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-remote-owned-mig-'))
    dirs.push(dir)
    const path = join(dir, 'orchestration.db')

    const initial = new OrchestrationDb(path)
    const run = initial.createRun({
      objective: 'Pre-migration run',
      coordinatorHandle: null,
      coordinatorPaneKey: null
    })
    const task = initial.createTask({ runId: run.id, spec: 'Existing remote work' })
    initial.db.exec(`
      INSERT INTO remote_run_links (conversation_id, run_id, environment_id, peer_fingerprint, home_fingerprint, server_name, state)
      VALUES ('conv_pre', '${run.id}', 'env_studio', 'fp_peer', 'fp_home', 'Mac Studio', 'open');
      INSERT INTO remote_placements (task_id, run_id, environment_id, conversation_id, state, request_key, prior_task_status, dispatch_id)
      VALUES ('${task.id}', '${run.id}', 'env_studio', 'conv_pre', 'accepted', 'req_pre', 'ready', 'ctx_pre_1');
      INSERT INTO remote_dispatches (dispatch_id, conversation_id, run_id, environment_id, task_id, status, worker_state, agent)
      VALUES ('ctx_pre_1', 'conv_pre', '${run.id}', 'env_studio', '${task.id}', 'dispatched', 'ready', 'codex');
    `)
    initial.close()

    // Strip the new index and columns to reproduce a pre-migration database on disk.
    const raw = new Database(path)
    raw.exec('DROP INDEX IF EXISTS idx_remote_dispatches_follow_up')
    raw.exec('ALTER TABLE remote_placements DROP COLUMN origin_ref')
    raw.exec('ALTER TABLE remote_dispatches DROP COLUMN origin_ref')
    raw.exec('ALTER TABLE remote_dispatches DROP COLUMN follow_up_of_dispatch_id')
    raw.close()

    for (let pass = 0; pass < 2; pass += 1) {
      const migrated = new OrchestrationDb(path)
      try {
        expect(migrated.hasColumn('remote_placements', 'origin_ref')).toBe(true)
        expect(migrated.hasColumn('remote_dispatches', 'origin_ref')).toBe(true)
        expect(migrated.hasColumn('remote_dispatches', 'follow_up_of_dispatch_id')).toBe(true)
        expect(hasIndex(migrated, 'idx_remote_dispatches_follow_up')).toBe(true)
        expect(
          migrated.db
            .prepare(
              'SELECT dispatch_id, origin_ref, follow_up_of_dispatch_id FROM remote_dispatches WHERE dispatch_id = ?'
            )
            .get('ctx_pre_1')
        ).toEqual({
          dispatch_id: 'ctx_pre_1',
          origin_ref: null,
          follow_up_of_dispatch_id: null
        })
      } finally {
        migrated.close()
      }
    }
  })
})
