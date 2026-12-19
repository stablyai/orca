import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { OrchestrationDb } from '../orchestration-db'
import { insertFleetEvent } from './fleet-event-store'
import { listFleetHistoryPods, listFleetHistoryWork } from './fleet-history-store'

const NO_IDS = { environmentId: null, name: null, pool: null, dispatchId: null }

describe('fleet history store', () => {
  let directory: string | undefined
  let db: OrchestrationDb | undefined

  afterEach(() => {
    db?.close()
    if (directory) {
      rmSync(directory, { recursive: true, force: true })
    }
  })

  function open(): OrchestrationDb {
    directory = mkdtempSync(join(tmpdir(), 'orca-fleet-history-'))
    db = new OrchestrationDb(join(directory, 'orchestration.db'))
    return db
  }

  it('reads settled work in the window across both stamp formats, with outcome and place', () => {
    const store = open()
    const sql = (text: string, ...args: (string | null)[]) => store.db.prepare(text).run(...args)
    // The store's own clock, which stamps the rows defaulted to datetime('now').
    const now = Date.parse(
      String(store.db.prepare(`SELECT strftime('%Y-%m-%dT%H:%M:%fZ', 'now') AS at`).get()?.at)
    )
    const ago = (hours: number) => new Date(now - hours * 3_600_000).toISOString()
    for (const id of ['done', 'stopped', 'old', 'pod', 'moved', 'running']) {
      sql(`INSERT INTO tasks (id, spec, task_title) VALUES (?, 'spec', ?)`, `t-${id}`, id)
    }
    const dispatch = (
      id: string,
      status: string,
      completedAt: string | null,
      failure: string | null = null
    ) =>
      sql(
        `INSERT INTO dispatch_contexts (id, task_id, status, dispatched_at, completed_at, last_failure)
         VALUES (?, ?, ?, datetime('now', '-3 hours'), ?, ?)`,
        id,
        `t-${id}`,
        status,
        completedAt,
        failure
      )
    dispatch('done', 'completed', ago(1))
    dispatch('stopped', 'failed', ago(2), 'stopped')
    dispatch('old', 'completed', ago(72))
    dispatch('pod', 'completed', ago(1))
    dispatch('moved', 'failed', ago(1))
    dispatch('running', 'dispatched', null)
    sql(
      `INSERT INTO federated_dispatches (dispatch_id, environment_id, environment_name, peer_fingerprint)
       VALUES ('pod', 'env-pod', 'pod-a', 'fp')`
    )
    sql(
      `INSERT INTO joined_workers (environment_id, tunnel_id, name, installation_id, machine_key, pool,
         link_id, credential_hash, state)
       VALUES ('env-pod', 'tun', 'pod-a', 'inst', 'key', 'k8s', 'link', 'hash', 'retired')`
    )
    // A paired server's own Dispatch, stamped by datetime('now'): settled counts, running does not.
    sql(`INSERT INTO tasks (id, spec, task_title) VALUES ('t-remote', 'spec', 'remote')`)
    for (const [id, state] of [
      ['remote', 'succeeded'],
      ['remote-live', 'ready']
    ]) {
      sql(
        `INSERT INTO remote_dispatches (dispatch_id, conversation_id, run_id, environment_id, task_id,
           status, worker_state)
         VALUES (?, 'c', 'r', 'env-paired', 't-remote', 'dispatched', ?)`,
        id,
        state
      )
    }
    insertFleetEvent(store, {
      ...NO_IDS,
      kind: 'worker_moved',
      fromDispatchId: 'moved',
      toName: 'there'
    })
    insertFleetEvent(store, {
      ...NO_IDS,
      kind: 'pool_member_created',
      pool: 'k8s',
      name: 'pod-a',
      reason: 'light'
    })

    const { work, truncated } = listFleetHistoryWork(store, ago(24), 50)

    expect(truncated).toBe(false)
    const byId = new Map(work.map((w) => [w.dispatchId, w]))
    expect([...byId.keys()].sort()).toEqual(['done', 'moved', 'pod', 'remote', 'stopped'])
    expect(byId.get('done')?.outcome).toBe('done')
    expect(byId.get('done')?.place).toEqual({ environmentId: 'local', name: null, pool: null })
    expect(byId.get('stopped')?.outcome).toBe('stopped')
    expect(byId.get('moved')?.outcome).toBe('moved')
    expect(byId.get('pod')?.place).toEqual({ environmentId: 'env-pod', name: 'pod-a', pool: 'k8s' })
    expect(byId.get('remote')?.place.environmentId).toBe('env-paired')
    expect(byId.get('done')?.startedAt).toMatch(/^\d{4}-\d\d-\d\dT.*Z$/)
    expect(listFleetHistoryPods(store, ago(24), 50)).toMatchObject([
      { pool: 'k8s', pod: 'pod-a', change: 'created', reason: 'light' }
    ])
    expect(listFleetHistoryWork(store, ago(24), 2)).toMatchObject({ truncated: true })
  })
})
