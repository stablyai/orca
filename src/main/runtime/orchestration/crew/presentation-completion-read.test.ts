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
  db.db
    .prepare(`INSERT INTO dispatch_contexts
    (id, run_id, task_id, assignee_orca_session_id, status, completed_at, created_at)
    VALUES ('first', ?, 'task_first', 'session_first', 'completed', ?, ?)`)
    .run(run.id, stamp, stamp)

  const workers: ControlledReader[] = []
  reader = new OrchestrationReaderClient(() => {
    const worker = new ControlledReader()
    workers.push(worker)
    return worker
  }, 250)
  vi.spyOn(orchestrationReader(), 'read').mockImplementation(reader.read.bind(reader))

  const read = () => db.listSessionDispatchesForPresentation(now).map(({ dispatch }) => dispatch.id)
  expect(read()).toEqual([])
  workers[0].capture()()
  await vi.advanceTimersByTimeAsync(0)
  expect(read()).toEqual(['first'])

  const external = new Database(path)
  try {
    external
      .prepare(`INSERT INTO dispatch_contexts
      (id, run_id, task_id, assignee_orca_session_id, status, completed_at, created_at)
      VALUES ('second', ?, 'task_second', 'session_second', 'completed', ?, ?)`)
      .run(run.id, stamp, stamp)
  } finally {
    external.close()
  }

  expect(read()).toEqual(['first'])
  await vi.advanceTimersByTimeAsync(100)
  expect(read()).toEqual(['first'])
  expect(workers[0].requests).toHaveLength(1)
  await vi.advanceTimersByTimeAsync(1_250)
  expect(read()).toEqual(['first'])
  expect(workers).toHaveLength(2)
  const deliver = workers[1].capture()
  db.db
    .prepare(`INSERT INTO dispatch_contexts
    (id, run_id, task_id, assignee_orca_session_id, status, completed_at, created_at)
    VALUES ('third', ?, 'task_third', 'session_third', 'completed', ?, ?)`)
    .run(run.id, stamp, stamp)
  deliver()
  await vi.advanceTimersByTimeAsync(0)
  expect(read().sort()).toEqual(['first', 'second', 'third'])
})
