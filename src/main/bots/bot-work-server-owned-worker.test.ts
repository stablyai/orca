import { describe, expect, it } from 'vitest'
import { ABANDONED_HERE } from '../runtime/orchestration/db/remote-owned/remote-dispatch-records'
import { projectServerOwnedWorker } from './bot-work-server-owned-worker'
import type { ServerOwnedWorkerRow } from './bot-work-server-owned-worker-rows'

function row(overrides: Partial<ServerOwnedWorkerRow> = {}): ServerOwnedWorkerRow {
  return {
    dispatch_id: 'dispatch-1',
    environment_id: 'env-1',
    task_id: 'task-1',
    status: 'dispatched',
    worker_state: null,
    agent: 'codex',
    task_settled_here: 0,
    progress_note: null,
    progress_updated_at: null,
    created_at: '2026-12-25T12:00:00.000Z',
    updated_at: '2026-12-25T12:05:00.000Z',
    spec: '{}',
    task_title: 'Task',
    display_name: null,
    link_state: null,
    server_name: null,
    ...overrides
  }
}

describe('projectServerOwnedWorker', () => {
  it('projects a locally abandoned worker as stopped with a settled time', () => {
    const worker = projectServerOwnedWorker(row({ task_settled_here: ABANDONED_HERE }), 'server-1')
    expect(worker.state).toBe('stopped')
    expect(worker.stopped).toBe(true)
    expect(worker.settledAt).toBe(Date.parse('2026-12-25T12:05:00.000Z'))
  })

  it('keeps a dispatched worker that was not settled here as working', () => {
    const worker = projectServerOwnedWorker(row(), 'server-1')
    expect(worker.state).toBe('working')
    expect(worker.stopped).toBe(false)
    expect(worker.settledAt).toBeNull()
  })
})
