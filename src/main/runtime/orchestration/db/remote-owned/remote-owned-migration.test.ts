import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import Database from '../../../../sqlite/sync-database'
import { OrchestrationDb } from '../orchestration-db'
import { hasColumn } from '../schema/schema-column-probes'
import { REMOTE_OWNED_SCHEMA_SQL } from './remote-owned-schema-sql'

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

    const raw = new Database(path)
    const preMigrationSchema = REMOTE_OWNED_SCHEMA_SQL.replace(/^\s*--[^\n]*$/gm, '')
      .replace(/^  origin_ref\s+TEXT,?$/gm, '')
      .replace(/^  follow_up_of_dispatch_id\s+TEXT$/gm, '')
      .replace(/,\s*\);/g, '\n);')
    try {
      raw.exec(preMigrationSchema)
      raw.exec(`
        INSERT INTO remote_run_links (conversation_id, run_id, environment_id, peer_fingerprint, home_fingerprint, server_name, state)
        VALUES ('conv_pre', 'run_pre', 'env_studio', 'fp_peer', 'fp_home', 'Mac Studio', 'open');
        INSERT INTO remote_placements (task_id, run_id, environment_id, conversation_id, state, request_key, prior_task_status, dispatch_id)
        VALUES ('task_pre', 'run_pre', 'env_studio', 'conv_pre', 'accepted', 'req_pre', 'ready', 'ctx_pre_1');
        INSERT INTO remote_dispatches (dispatch_id, conversation_id, run_id, environment_id, task_id, status, worker_state, agent)
        VALUES ('ctx_pre_1', 'conv_pre', 'run_pre', 'env_studio', 'task_pre', 'dispatched', 'ready', 'codex');
      `)
    } finally {
      raw.close()
    }

    for (let pass = 0; pass < 2; pass += 1) {
      const migrated = new OrchestrationDb(path)
      try {
        expect(hasColumn(migrated.db, 'remote_placements', 'origin_ref')).toBe(true)
        expect(hasColumn(migrated.db, 'remote_dispatches', 'origin_ref')).toBe(true)
        expect(hasColumn(migrated.db, 'remote_dispatches', 'follow_up_of_dispatch_id')).toBe(true)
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
