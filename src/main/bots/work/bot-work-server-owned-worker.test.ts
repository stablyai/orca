import { describe, expect, it } from 'vitest'
import { ABANDONED_HERE } from '../../runtime/orchestration/db/remote-owned/remote-dispatch-records'
import { projectServerOwnedWorker } from './bot-work-server-owned-worker'
import type { ServerOwnedWorkerRow } from './bot-work-server-owned-worker-rows'

function row(overrides: Partial<ServerOwnedWorkerRow> = {}): ServerOwnedWorkerRow {
  return {
    root_id: 'dispatch-1',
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
  it.each([null, 'closed'])('projects a locally abandoned worker as stopped (link %s)', (link) => {
    const worker = projectServerOwnedWorker(
      row({ worker_state: 'ready', task_settled_here: ABANDONED_HERE, link_state: link }),
      'server-1'
    )
    expect(worker.state).toBe('stopped')
    expect(worker.stopped).toBe(true)
    expect(worker.settledAt).toBe(Date.parse('2026-12-25T12:05:00.000Z'))
  })

  it("shows the server's final state over an earlier local abandon", () => {
    const worker = projectServerOwnedWorker(
      row({ status: 'completed', worker_state: 'succeeded', task_settled_here: ABANDONED_HERE }),
      'server-1'
    )
    expect(worker.state).toBe('completed')
    expect(worker.stopped).toBe(false)
  })

  it.each([
    ['the linked start', 'dispatch-1', true],
    ['a follow-up of it', 'dispatch-2', false]
  ])('says whether the start failed when %s never ran', (_name, dispatchId, startFailed) => {
    const worker = projectServerOwnedWorker(
      row({ dispatch_id: dispatchId, status: 'failed' }),
      'server-1'
    )
    expect(worker).toMatchObject({ state: 'failed', startFailed })
  })

  it('keeps a worker with an unanswered stop as working', () => {
    const worker = projectServerOwnedWorker(row({ task_settled_here: 1 }), 'server-1')
    expect(worker.state).toBe('working')
    expect(worker.stopped).toBe(false)
  })

  it('keeps a dispatched worker that was not settled here as working', () => {
    const worker = projectServerOwnedWorker(row(), 'server-1')
    expect(worker.state).toBe('working')
    expect(worker.stopped).toBe(false)
    expect(worker.settledAt).toBeNull()
  })
})
