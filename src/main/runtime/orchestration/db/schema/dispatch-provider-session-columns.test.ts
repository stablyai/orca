import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import Database from '../../../../sqlite/sync-database'
import { recordDispatchProviderSession } from '../dispatch-context/dispatch-provider-session'
import { OrchestrationDb } from '../orchestration-db'
import { createRootDispatch } from '../root-dispatch-test-fixture'

const directory = mkdtempSync(join(tmpdir(), 'orca-provider-session-'))
afterEach(() => rmSync(directory, { recursive: true, force: true }))

it('opens a database from before Dispatches kept their provider session, with its rows', () => {
  const path = join(directory, 'orchestration.db')
  const seeded = new OrchestrationDb(path)
  const run = seeded.createRun({
    objective: 'existing run',
    coordinatorHandle: null,
    coordinatorPaneKey: null
  })
  const task = seeded.createTask({ runId: run.id, spec: 'existing task' })
  const { id } = createRootDispatch(seeded, task.id, 'term_worker')
  seeded.close()

  const raw = new Database(path)
  // SQLite won't drop a column its view and triggers read; the next open rebuilds them.
  const readers = raw
    .prepare("SELECT name FROM sqlite_master WHERE type = 'trigger' AND sql LIKE '%peer_run%'")
    .all()
  raw.exec(`
    ${readers.map(({ name }) => `DROP TRIGGER ${String(name)};`).join('\n')}
    DROP VIEW peer_run_dispatch_state;
    ALTER TABLE dispatch_contexts DROP COLUMN provider_session_id;
    ALTER TABLE remote_dispatches DROP COLUMN provider_session_id;
  `)
  raw.close()

  const db = new OrchestrationDb(path)
  try {
    expect(db.getDispatchContextById(id)).toMatchObject({
      assignee_handle: 'term_worker',
      provider_session_id: null
    })
    expect(db.hasColumn('remote_dispatches', 'provider_session_id')).toBe(true)
    recordDispatchProviderSession(db, { dispatchId: id, providerSessionId: 'ses_worker' })
    expect(db.getDispatchContextById(id)?.provider_session_id).toBe('ses_worker')
  } finally {
    db.close()
  }
})
