import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import Database from '../../../../sqlite/sync-database'
import { completionTable } from '../dispatch-context/presentation-completion-schema'
import { withPresentationCompletionSource } from '../dispatch-context/presentation-completion-source'
import { OrchestrationDb } from '../orchestration-db'
import { hasOrchestrationState } from '../orchestration-state-probe'
import { EXPECTED_CACHE_REVISION_TRIGGERS } from './orchestration-cache-revision-schema'
import {
  installOrchestrationCacheRevisions,
  readAgentSenderExternalVersions,
  readOrchestrationCacheExternalVersion
} from './orchestration-cache-revisions'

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
    expect(hasOrchestrationState(mainDb)).toBe(false)
    const vProj0 = readOrchestrationCacheExternalVersion(mainDb.db, 'projection_facts')
    const vHist0 = readOrchestrationCacheExternalVersion(mainDb.db, 'agent_sender_history')
    const vPrin0 = readOrchestrationCacheExternalVersion(mainDb.db, 'agent_sender_principals')
    const vLink0 = readOrchestrationCacheExternalVersion(mainDb.db, 'linked_worker_states')
    expect(vProj0.startsWith('rev:')).toBe(true)

    // 1. Same-connection write + rollback: own-bump tracking cancels out so external version does not move.
    const runId = mainDb.runs.createRun({
      objective: 'test run',
      coordinatorHandle: 'term_coord',
      coordinatorPaneKey: null
    }).id
    const taskId = mainDb.tasks.createTask({ runId, spec: 'spec' }).id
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

    // 3b. External attempt_observation_facts insert invalidates both projection_facts and linked_worker_states.
    external
      .prepare(
        `INSERT INTO attempt_observation_facts (id, dispatch_id, task_id, sequence, authority_id, authority_clock, facet, payload, home_received_at)
         VALUES ('obs-1', 'ctx_obs', ?, 1, 'home', 'home', 'outcome', '{}', 1000)`
      )
      .run(taskId)
    const vProjObs = readOrchestrationCacheExternalVersion(mainDb.db, 'projection_facts')
    const vLinkObs = readOrchestrationCacheExternalVersion(mainDb.db, 'linked_worker_states')
    expect(vProjObs).not.toBe(vProj1)
    expect(vLinkObs).not.toBe(vLink1)

    // 3c. External current_delivery heartbeat message to dispatch:* invalidates projection_facts,
    //     while a legacy_direct heartbeat does not.
    external
      .prepare(
        `INSERT INTO messages (id, run_id, delivery_contract, from_handle, to_handle, type, subject, body, read, created_at)
         VALUES ('msg-hb-skip', ?, 'legacy_direct', 'term_coord', 'dispatch:ctx_obs', 'heartbeat', 'hb', '', 0, '2026-12-04T00:00:00.000Z')`
      )
      .run(runId)
    expect(readOrchestrationCacheExternalVersion(mainDb.db, 'projection_facts')).toBe(vProjObs)

    external
      .prepare(
        `INSERT INTO messages (id, run_id, delivery_contract, from_handle, to_handle, type, subject, body, read, created_at)
         VALUES ('msg-hb-guidance', ?, 'current_delivery', 'term_coord', 'dispatch:ctx_obs', 'heartbeat', 'hb', '', 0, '2026-12-04T00:00:00.000Z')`
      )
      .run(runId)
    const vProjMsg = readOrchestrationCacheExternalVersion(mainDb.db, 'projection_facts')
    expect(vProjMsg).not.toBe(vProjObs)

    // 3d. Combined agent-sender reader returns both scopes consistently in one query
    //     and isolates principals vs history updates.
    const senderBoth0 = readAgentSenderExternalVersions(mainDb.db)
    expect(senderBoth0.history).toBe(vHist0)
    expect(senderBoth0.principals).toBe(vPrin0)
    external
      .prepare(
        `INSERT INTO remote_dispatch_attachments (
           dispatch_id, task_id, home_peer_fingerprint, runtime_epoch, pane_key, process_incarnation, state
         ) VALUES ('ctx_att', ?, 'peer-1', 'ep-1', 'pane-1', 'inc-1', 'starting')`
      )
      .run(taskId)
    const senderBoth1 = readAgentSenderExternalVersions(mainDb.db)
    expect(senderBoth1.history).not.toBe(senderBoth0.history)
    expect(senderBoth1.principals).toBe(senderBoth0.principals)

    // 4. Failure proof — revision row behind after crash/downgrade: forces a version change
    //    even inside a SAVEPOINT/transaction, settles on the second read (no infinite rebuild loop),
    //    and does not cross-contaminate other scopes.
    external
      .prepare('UPDATE orchestration_cache_revisions SET projection_facts = 0 WHERE id = 1')
      .run()
    mainDb.db.exec('SAVEPOINT sp_behind_read')
    const vProjBehind = readOrchestrationCacheExternalVersion(mainDb.db, 'projection_facts')
    const vProjBehindStable = readOrchestrationCacheExternalVersion(mainDb.db, 'projection_facts')
    mainDb.db.exec('RELEASE sp_behind_read')
    expect(vProjBehind).not.toBe(vProjMsg)
    expect(vProjBehindStable).toBe(vProjBehind)
    expect(readOrchestrationCacheExternalVersion(mainDb.db, 'linked_worker_states')).toBe(vLinkObs)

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

    // Restore row, then verify dropped or spoofed persistent trigger forces fallback,
    // and reading inside a rolled-back transaction does not poison verifiedSchemaVersion.
    external.prepare('INSERT INTO orchestration_cache_revisions (id) VALUES (1)').run()
    const vRestored = readOrchestrationCacheExternalVersion(mainDb.db, 'projection_facts')
    expect(vRestored.startsWith('rev:')).toBe(true)

    // Altered trigger body is caught by exact (name, sql) verification.
    external.exec('DROP TRIGGER orch_cache_rev_dispatch_contexts_update')
    external.exec(
      `CREATE TRIGGER orch_cache_rev_dispatch_contexts_update AFTER UPDATE ON dispatch_contexts BEGIN SELECT 1; END`
    )
    const vAlteredTrigger = readOrchestrationCacheExternalVersion(mainDb.db, 'projection_facts')
    expect(vAlteredTrigger.startsWith('fallback:')).toBe(true)

    // Schema-verification rollback: repairing the trigger inside a rolled-back transaction must NOT
    // memoize verifiedSchemaVersion even when a later unrelated DDL lands on that same schema_version.
    const expectedDcUpdateSql = EXPECTED_CACHE_REVISION_TRIGGERS.get(
      'orch_cache_rev_dispatch_contexts_update'
    )!
    mainDb.db.exec('BEGIN IMMEDIATE')
    mainDb.db.exec('DROP TRIGGER orch_cache_rev_dispatch_contexts_update')
    mainDb.db.exec(expectedDcUpdateSql)
    expect(
      readOrchestrationCacheExternalVersion(mainDb.db, 'projection_facts').startsWith('rev:')
    ).toBe(true)
    mainDb.db.exec('ROLLBACK')
    external.exec('CREATE TABLE temp_schema_version_probe (id INTEGER)')
    external.exec('DROP TABLE temp_schema_version_probe')
    expect(
      readOrchestrationCacheExternalVersion(mainDb.db, 'projection_facts').startsWith('fallback:')
    ).toBe(true)

    // Installer upgrade repairs the altered trigger transactionally so healthy rev: keys resume.
    installOrchestrationCacheRevisions(mainDb.db)
    expect(
      readOrchestrationCacheExternalVersion(mainDb.db, 'projection_facts').startsWith('rev:')
    ).toBe(true)

    // Installer rollback: if trigger installation fails mid-transaction, prior trigger drops roll back atomically.
    mainDb.db.exec('DROP TRIGGER orch_cache_rev_dispatch_contexts_update')
    mainDb.db.exec('DROP TABLE decision_gates')
    expect(() => installOrchestrationCacheRevisions(mainDb.db)).toThrow()
    expect(mainDb.db.isTransaction).toBe(false)
    const runsTriggerAfterRollback = mainDb.db
      .prepare(
        `SELECT 1 FROM main.sqlite_master WHERE type = 'trigger' AND name = 'orch_cache_rev_runs_insert'`
      )
      .get()
    expect(runsTriggerAfterRollback).toBeDefined()
  } finally {
    external.close()
    mainDb.close()
  }
})

it('refreshes completion membership after a watched write commits past the pinned snapshot', () => {
  dir = mkdtempSync(join(tmpdir(), 'orca-cache-rev-'))
  const dbPath = join(dir, 'orchestration.db')
  const main = new OrchestrationDb(dbPath)
  const writer = new Database(dbPath)
  const now = Date.UTC(2026, 11, 6, 12)
  const timestamp = new Date(now).toISOString()
  const completions = () =>
    main.db
      .prepare(`SELECT id FROM temp.${completionTable}`)
      .all()
      .map((row) => row.id)

  try {
    const { id: runId } = main.runs.createRun({
      objective: 'late completion',
      coordinatorHandle: null,
      coordinatorPaneKey: null
    })
    const { id: taskId } = main.tasks.createTask({ runId, spec: 'complete outside the reader' })
    const initial = withPresentationCompletionSource(main.db, now, (snapshot) => snapshot)
    writer
      .prepare(
        `INSERT INTO mutation_receipts (caller_fingerprint, request_id, method, payload_hash, state)
         VALUES ('cli', 'unrelated', 'agent.send', 'h1', 'completed')`
      )
      .run()
    withPresentationCompletionSource(main.db, now, (snapshot) => {
      expect(snapshot).toEqual(initial)
      writer
        .prepare(
          `INSERT INTO dispatch_contexts (id, run_id, task_id, status, created_at, completed_at)
           VALUES ('late', ?, ?, 'completed', ?, ?)`
        )
        .run(runId, taskId, timestamp, timestamp)
      expect(completions()).toEqual([])
    })
    withPresentationCompletionSource(main.db, now, (snapshot) => {
      expect(snapshot.version).not.toBe(initial.version)
      expect(completions()).toEqual(['late'])
    })

    writer.exec(`UPDATE orchestration_cache_revisions
      SET projection_facts = 1e20, agent_sender_history = 1e20 WHERE id = 1`)
    const corrupt = withPresentationCompletionSource(main.db, now, (snapshot) => snapshot)
    const sender = readAgentSenderExternalVersions(main.db)
    expect(corrupt.version).toMatch(/^fallback:/)
    expect(sender.history).toMatch(/^fallback:/)
    writer.exec("UPDATE dispatch_contexts SET completed_at = NULL WHERE id = 'late'")
    withPresentationCompletionSource(main.db, now, (snapshot) => {
      expect(snapshot.version).not.toBe(corrupt.version)
      expect(completions()).toEqual([])
    })
    expect(readAgentSenderExternalVersions(main.db).history).not.toBe(sender.history)
  } finally {
    writer.close()
    main.close()
  }
})
