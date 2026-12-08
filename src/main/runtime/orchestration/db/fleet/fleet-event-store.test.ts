import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { OrchestrationDb } from '../orchestration-db'
import {
  FLEET_EVENT_KEEP_ROWS,
  insertFleetEvent,
  listFleetEvents,
  trimFleetEvents
} from './fleet-event-store'

const blocked = {
  kind: 'start_blocked' as const,
  environmentId: null,
  name: null,
  pool: 'k8s',
  dispatchId: null
}

describe('fleet event store', () => {
  let directory: string | undefined
  let db: OrchestrationDb | undefined

  afterEach(() => {
    db?.close()
    if (directory) {
      rmSync(directory, { recursive: true, force: true })
    }
  })

  function open(): OrchestrationDb {
    directory = mkdtempSync(join(tmpdir(), 'orca-fleet-events-'))
    db = new OrchestrationDb(join(directory, 'orchestration.db'))
    return db
  }

  it('reads back newest first, pages by id, and keeps only the newest rows and days', () => {
    const store = open()
    for (let i = 0; i < FLEET_EVENT_KEEP_ROWS + 10; i += 1) {
      insertFleetEvent(store, { ...blocked, reason: `limit ${i}. No effects were applied.` })
    }
    store.db
      .prepare(`UPDATE fleet_events SET at = '2000-01-01T00:00:00.000Z' WHERE id = ?`)
      .run(FLEET_EVENT_KEEP_ROWS + 10)
    trimFleetEvents(store)

    const newest = listFleetEvents(store, { limit: 3 })
    expect(newest.map((e) => e.reason)).toEqual([
      `limit ${FLEET_EVENT_KEEP_ROWS + 8}.`,
      `limit ${FLEET_EVENT_KEEP_ROWS + 7}.`,
      `limit ${FLEET_EVENT_KEEP_ROWS + 6}.`
    ])
    const older = listFleetEvents(store, { limit: 1, before: newest[2].id })
    expect(older[0].reason).toBe(`limit ${FLEET_EVENT_KEEP_ROWS + 5}.`)
    const count = store.db.prepare('SELECT COUNT(*) AS n FROM fleet_events').get()
    expect(count?.n).toBe(FLEET_EVENT_KEEP_ROWS - 1)
  })
})
