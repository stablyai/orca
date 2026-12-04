import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import Database from '../../../../sqlite/sync-database'
import { OrchestrationDb } from '../orchestration-db'
import { readOrchestrationCacheExternalVersion } from './orchestration-cache-revisions'

let dir: string | undefined

afterEach(() => {
  if (dir) {
    rmSync(dir, { recursive: true, force: true })
    dir = undefined
  }
})

it('ignores unrelated external commits and same-connection writes, invalidates on watched external writes, and falls back safely on missing/behind revision rows or dropped triggers', () => {
  dir = mkdtempSync(join(tmpdir(), 'orca-cache-rev-'))
  const dbPath = join(dir, 'orchestration.db')
  const mainDb = new OrchestrationDb(dbPath)
  const external = new Database(dbPath)

  try {
    const vProj0 = readOrchestrationCacheExternalVersion(mainDb.db, 'projection_facts')
    const vHist0 = readOrchestrationCacheExternalVersion(mainDb.db, 'agent_sender_history')
    const vPrin0 = readOrchestrationCacheExternalVersion(mainDb.db, 'agent_sender_principals')
    const vLink0 = readOrchestrationCacheExternalVersion(mainDb.db, 'linked_worker_states')
    expect(vProj0.startsWith('rev:')).toBe(true)

    // 1. Same-connection write + rollback: own-bump tracking cancels out so external version does not move.
    const runId = mainDb.createRun({
      objective: 'test run',
      coordinatorHandle: 'term_coord',
      coordinatorPaneKey: null
    }).id
    const taskId = mainDb.createTask({ runId, spec: 'spec' }).id
    expect(readOrchestrationCacheExternalVersion(mainDb.db, 'projection_facts')).toBe(vProj0)
    expect(readOrchestrationCacheExternalVersion(mainDb.db, 'linked_worker_states')).toBe(vLink0)

    mainDb.db.exec('SAVEPOINT sp_rollback')
    mainDb.db.prepare('UPDATE tasks SET spec = ? WHERE id = ?').run('rolled back', taskId)
    mainDb.db.exec('ROLLBACK TO sp_rollback')
    mainDb.db.exec('RELEASE sp_rollback')
    expect(readOrchestrationCacheExternalVersion(mainDb.db, 'projection_facts')).toBe(vProj0)
    expect(readOrchestrationCacheExternalVersion(mainDb.db, 'linked_worker_states')).toBe(vLink0)

    // 2. Outside writer (CLI) commits to unrelated tables and incremental_vacuum: data_version moves,
    //    but NONE of the 4 logical cache versions move (zero full rebuilds).
    const dvBefore = Number(mainDb.db.pragma('data_version', { simple: true }))
    external
      .prepare(
        `INSERT INTO mutation_receipts (caller_fingerprint, request_id, method, payload_hash, state)
         VALUES ('cli', 'req-1', 'agent.send', 'h1', 'completed')`
      )
      .run()
    external.exec('PRAGMA incremental_vacuum(1)')
    // Acquire snapshot on main and verify data_version actually advanced.
    expect(readOrchestrationCacheExternalVersion(mainDb.db, 'projection_facts')).toBe(vProj0)
    expect(readOrchestrationCacheExternalVersion(mainDb.db, 'agent_sender_history')).toBe(vHist0)
    expect(readOrchestrationCacheExternalVersion(mainDb.db, 'agent_sender_principals')).toBe(vPrin0)
    expect(readOrchestrationCacheExternalVersion(mainDb.db, 'linked_worker_states')).toBe(vLink0)
    const dvAfter = Number(mainDb.db.pragma('data_version', { simple: true }))
    expect(dvAfter).not.toBe(dvBefore)

    // 3. Outside writer modifies a watched table (tasks): projection_facts and linked_worker_states move,
    //    while unrelated scopes (agent_sender_history, agent_sender_principals) stay unchanged.
    external.prepare('UPDATE tasks SET spec = ? WHERE id = ?').run('external edit', taskId)
    const vProj1 = readOrchestrationCacheExternalVersion(mainDb.db, 'projection_facts')
    const vLink1 = readOrchestrationCacheExternalVersion(mainDb.db, 'linked_worker_states')
    expect(vProj1).not.toBe(vProj0)
    expect(vLink1).not.toBe(vLink0)
    expect(readOrchestrationCacheExternalVersion(mainDb.db, 'agent_sender_history')).toBe(vHist0)
    expect(readOrchestrationCacheExternalVersion(mainDb.db, 'agent_sender_principals')).toBe(vPrin0)

    // 4. Failure proof — revision row behind after crash/downgrade: forces a version change.
    external
      .prepare('UPDATE orchestration_cache_revisions SET projection_facts = 0 WHERE id = 1')
      .run()
    const vProjBehind = readOrchestrationCacheExternalVersion(mainDb.db, 'projection_facts')
    expect(vProjBehind).not.toBe(vProj1)

    // 5. Failure proof — revision row missing: falls back to data_version and tracks further external writes.
    external.prepare('DELETE FROM orchestration_cache_revisions WHERE id = 1').run()
    const vProjMissing = readOrchestrationCacheExternalVersion(mainDb.db, 'projection_facts')
    expect(vProjMissing.startsWith('fallback:')).toBe(true)
    expect(vProjMissing).not.toBe(vProjBehind)

    external
      .prepare(
        `INSERT INTO mutation_receipts (caller_fingerprint, request_id, method, payload_hash, state)
         VALUES ('cli', 'req-2', 'agent.send', 'h2', 'completed')`
      )
      .run()
    const vProjMissing2 = readOrchestrationCacheExternalVersion(mainDb.db, 'projection_facts')
    expect(vProjMissing2.startsWith('fallback:')).toBe(true)
    expect(vProjMissing2).not.toBe(vProjMissing)

    // Restore row, then verify dropped persistent trigger forces schema_version check -> fallback.
    external.prepare('INSERT INTO orchestration_cache_revisions (id) VALUES (1)').run()
    const vRestored = readOrchestrationCacheExternalVersion(mainDb.db, 'projection_facts')
    expect(vRestored.startsWith('rev:')).toBe(true)

    external.exec('DROP TRIGGER orch_cache_rev_dispatch_contexts_update')
    const vDroppedTrigger = readOrchestrationCacheExternalVersion(mainDb.db, 'projection_facts')
    expect(vDroppedTrigger.startsWith('fallback:')).toBe(true)
  } finally {
    external.close()
    mainDb.close()
  }
})
