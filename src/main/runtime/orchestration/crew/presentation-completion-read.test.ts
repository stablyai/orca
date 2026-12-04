import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import Database from '../../../sqlite/sync-database'
import { OrchestrationDb } from '../db/orchestration-db'
import {
  OrchestrationReaderClient,
  orchestrationReader
} from '../db/reader-worker/orchestration-reader-client'
import {
  closeOrchestrationReader,
  handleOrchestrationRead
} from '../db/reader-worker/orchestration-reader-entry'
import type { OrchestrationReaderRequest } from '../db/reader-worker/orchestration-reader-protocol'

const directory = mkdtempSync(join(tmpdir(), 'orca-presentation-completion-'))
const path = join(directory, 'orchestration.db')
const db = new OrchestrationDb(path)
let reader: OrchestrationReaderClient | undefined

// Control delivery at the thread boundary while exercising the real reader protocol and SQL.
class ControlledReader extends EventEmitter {
  readonly requests: OrchestrationReaderRequest[] = []
  postMessage(request: OrchestrationReaderRequest): void {
    this.requests.push(request)
  }
  unref(): void {}
  terminate(): Promise<number> {
    return Promise.resolve(0)
  }
  capture(): () => void {
    const request = this.requests.shift()
    if (!request) {
      throw new Error('Expected a completion read')
    }
    const response = handleOrchestrationRead(request)
    return () => this.emit('message', response)
  }
}

afterEach(async () => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  db.close()
  await reader?.close()
  closeOrchestrationReader()
  rmSync(directory, { recursive: true, force: true })
})

it('keeps the last completion snapshot while a reply is missing and refreshes after the timeout', async () => {
  vi.useFakeTimers()
  const now = Date.now()
  const stamp = new Date(now).toISOString()
  const run = db.createRun({
    objective: 'Read completions',
    coordinatorHandle: null,
    coordinatorPaneKey: null
  })
  function add(
    connection: Database.Database,
    id: string,
    status = 'completed',
    session = `session_${id}`
  ) {
    connection
      .prepare(`INSERT INTO dispatch_contexts
      (id, run_id, task_id, assignee_orca_session_id, status, completed_at, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)`)
      .run(id, run.id, `task_${id}`, session, status, status === 'completed' ? stamp : null, stamp)
  }
  add(db.db, 'first')
  add(db.db, 'active_a', 'dispatched', 'worker_session')

  const workers: ControlledReader[] = []
  reader = new OrchestrationReaderClient(() => {
    const worker = new ControlledReader()
    workers.push(worker)
    return worker
  }, 250)
  vi.spyOn(orchestrationReader(), 'read').mockImplementation(reader.read.bind(reader))

  const read = () =>
    db
      .listSessionDispatchesForPresentation(now)
      .map(({ dispatch }) => dispatch.id)
      .sort()
  db.db.exec('BEGIN')
  expect(read()).toEqual(['active_a'])
  db.db.exec('COMMIT')
  workers[0].capture()()
  await vi.advanceTimersByTimeAsync(0)
  expect(read()).toEqual(['active_a', 'first'])

  const external = new Database(path)
  try {
    add(external, 'second')
    expect(read()).toEqual(['active_a', 'first'])
    db.db
      .prepare(
        "UPDATE dispatch_contexts SET status = 'completed', completed_at = ? WHERE id = 'active_a'"
      )
      .run(stamp)
    add(db.db, 'active_b', 'dispatched', 'worker_session')
    await vi.advanceTimersByTimeAsync(100)
    expect(read()).toEqual(['active_b', 'first'])
    expect(workers[0].requests).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(1_250)
    expect(read()).toEqual(['active_b', 'first'])
    expect(workers).toHaveLength(2)
    const deliver = workers[1].capture()
    add(db.db, 'third')
    add(external, 'fourth')
    expect(read()).toEqual(['active_b', 'first', 'third'])
    deliver()
    await vi.advanceTimersByTimeAsync(0)
    expect(read()).toEqual(['active_b', 'first', 'second', 'third'])

    await vi.advanceTimersByTimeAsync(1_000)
    expect(read()).toEqual(['active_b', 'first', 'second', 'third'])
    for (let index = 0; index < 65; index++) {
      add(db.db, `burst_${index}`)
    }
    const whileOverflowed = read()
    expect(whileOverflowed).toContain('active_b')
    expect(whileOverflowed).not.toContain('fourth')
    workers[1].capture()()
    await vi.advanceTimersByTimeAsync(0)
    const refreshed = read()
    expect(refreshed).toHaveLength(70)
    expect(refreshed).toContain('burst_64')
    expect(refreshed).toContain('fourth')

    await vi.advanceTimersByTimeAsync(1_000)
    expect(read()).toEqual(refreshed)
    expect(workers[1].requests).toHaveLength(1)
    workers[1].emit('exit', 9)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(read()).toEqual(refreshed)
    expect(workers).toHaveLength(3)
    workers[2].capture()()
    await vi.advanceTimersByTimeAsync(0)
    expect(read()).toEqual(refreshed)
  } finally {
    external.close()
  }
})
