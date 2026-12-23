import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createOrcaSessionId } from '../../../../shared/agent-session/identity/orca-session-address'
import { describeTerminalExitCause } from '../../../../shared/terminal/pty/lifecycle/terminal-exit-cause'
import type { TerminalExitCause } from '../../../../shared/terminal/pty/lifecycle/terminal-exit-cause'
import { OrchestrationDb } from '../db/orchestration-db'
import {
  mintStructuredWorkerHandle,
  mintStructuredWorkerPaneKey,
  structuredWorkerIdentities,
  structuredWorkerProcessIncarnation
} from '../terminal-authority/structured-sessions/structured-worker-identity'
import { reportChatWorkerClosedByUser } from '../workers/turn-stops/chat-worker-provider-death'
import { reconcileLifecycleMessage } from '../workers/lifecycle/lifecycle-reconciliation'
import { observeTerminalWorkerExit } from '../workers/lifecycle/worker-exit-observation'
import { readWorkerDock } from './worker-dock-read'

// A worker a person closed leaves the dock like a stopped one; any other end stays a failure.
const session = createOrcaSessionId(() => '22222222-2222-4222-8222-222222222222')
const party = `orca_session_id:${session}`
const chat = createOrcaSessionId(() => '44444444-4444-4444-8444-444444444444')
const HANDLE = 'term_worker'
const PANE = 'tab-1:11111111-1111-4111-8111-111111111111'
const CHAT_HANDLE = mintStructuredWorkerHandle()
let db: OrchestrationDb

beforeEach(() => {
  db = new OrchestrationDb(':memory:')
})
afterEach(() => {
  structuredWorkerIdentities.forget(CHAT_HANDLE)
  db.close()
  vi.useRealTimers()
})

function startWorker(handle = HANDLE, paneKey = PANE, processIncarnation = 'pty:1') {
  const run = db.createRun({
    objective: 'work',
    coordinatorHandle: 'term_coordinator',
    coordinatorPaneKey: 'tab-0:33333333-3333-4333-8333-333333333333'
  })
  const task = db.createTask({ runId: run.id, spec: 'Verify journal writes' })
  const { dispatch } = db.createStartingWorkerDispatch({
    creator: { kind: 'session', orcaSessionId: session },
    maxDepth: 10,
    taskId: task.id,
    startOptions: { agent: 'codex' }
  })
  db.prepareStartingWorkerAuthority({
    dispatchId: dispatch.id,
    handle,
    paneKey,
    processIncarnation,
    hostScope: JSON.stringify({ kind: 'local', hostId: 'local' }),
    worktreeId: 'repo::/w',
    terminalOwnership: 'created',
    effects: [],
    setupState: 'not_applicable'
  })
  db.markWorkerDispatchReady(dispatch.id)
  return { taskId: task.id, id: dispatch.id }
}

function end(cause: TerminalExitCause, handle = HANDLE, paneKey = PANE) {
  observeTerminalWorkerExit(
    db,
    'runtime',
    {
      handle,
      paneKey,
      processIncarnation: 'pty:1',
      error: describeTerminalExitCause(cause),
      options: { workerProcessExited: true, terminationReason: cause.kind },
      processExited: true,
      gone: { reason: 'lost', cause: 'it ended', lastOutput: undefined }
    },
    { getDb: () => db, notify: vi.fn(), isWaitingForMail: () => false }
  )
}

const dock = (currentOnly: boolean) =>
  readWorkerDock(db, { party, direction: 'around', currentOnly }).rows.map((row) => [
    row.dispatchId,
    row.state,
    row.reason
  ])
const coordinatorMail = () =>
  db.db
    .prepare('SELECT subject FROM messages ORDER BY sequence')
    .all()
    .map((row) => String(row.subject))

it('keeps a worker a person closed out of the dock, and still tells its coordinator', () => {
  const worker = startWorker()
  end({ kind: 'operator_close' })

  expect(db.getDispatchContextById(worker.id)).toMatchObject({
    status: 'failed',
    termination_reason: 'operator_close'
  })
  expect(db.getWorkerDispatch(worker.id)?.state).toBe('failed')
  expect(coordinatorMail()).toEqual([expect.stringContaining('Worker lost without reporting')])
  expect(dock(true)).toEqual([])
  expect(dock(false)).toEqual([])
})

it.each<[string, TerminalExitCause]>([
  ['was killed', { kind: 'signaled', signal: 9 }],
  ['exited with an error', { kind: 'exited', exitCode: 1 }],
  ['was lost with its host', { kind: 'unknown', reason: 'host_lost' }]
])('keeps a failure for a worker that %s', (_name, cause) => {
  const worker = startWorker()
  end(cause)

  expect(dock(true)).toEqual([[worker.id, 'failed', expect.any(String)]])
  expect(dock(false)).toEqual([[worker.id, 'failed', expect.any(String)]])
})

it('keeps a failure the worker reported before a person closed it', () => {
  const worker = startWorker()
  db.settleWorkerReport({
    taskId: worker.taskId,
    dispatchId: worker.id,
    outcome: 'failed',
    result: 'Tests failed'
  })
  end({ kind: 'operator_close' })

  expect(dock(true)).toEqual([[worker.id, 'failed', expect.any(String)]])
})

it('keeps a chat worker a person closed out of the dock', () => {
  const worker = startWorker(
    CHAT_HANDLE,
    mintStructuredWorkerPaneKey(chat),
    structuredWorkerProcessIncarnation(chat)
  )
  reportChatWorkerClosedByUser({ sessionId: chat, fence: 1 }, 'runtime', {
    getDb: () => db,
    notify: vi.fn(),
    isWaitingForMail: () => false
  })

  expect(db.getDispatchContextById(worker.id)?.termination_reason).toBe('operator_close')
  expect(coordinatorMail()).toEqual([expect.stringContaining('Worker lost without reporting')])
  expect(dock(true)).toEqual([])
})

it('keeps a worker stopped with worker-stop out of the dock when its terminal then closes', () => {
  const worker = startWorker()
  db.beginWorkerStop(worker.id, 'runtime')
  end({ kind: 'operator_close' })

  expect(db.getWorkerDispatch(worker.id)?.state).toBe('stopped')
  expect(dock(true)).toEqual([])
  expect(dock(false)).toEqual([])
})

it('keeps a worker that reported success out of the dock when a person then closes it', () => {
  const worker = startWorker()
  // As a worker's own report arrives (send-point-to-point.ts): its mail is stored, then settles the Dispatch.
  const report = db.insertMessage({
    from: HANDLE,
    to: 'term_coordinator',
    subject: 'Tests pass',
    type: 'worker_done',
    payload: JSON.stringify({
      taskId: worker.taskId,
      dispatchId: worker.id,
      outcome: 'succeeded'
    }),
    senderPaneKey: PANE,
    senderDispatchId: worker.id
  })
  expect(reconcileLifecycleMessage(db, report)).toMatchObject({ action: 'completed' })
  end({ kind: 'operator_close' })

  expect(db.getWorkerDispatch(worker.id)?.state).toBe('succeeded')
  expect(dock(true)).toEqual([])
  expect(dock(false)).toEqual([])
})

it('never lets workers a person closed push a real failure out of the current dock', () => {
  vi.useFakeTimers({ now: Date.now(), toFake: ['Date'] })
  const lost = startWorker()
  end({ kind: 'signaled', signal: 9 })
  for (let index = 2; index <= 6; index++) {
    vi.setSystemTime(Date.now() + 60_000)
    const handle = `term_worker_${index}`
    const paneKey = `tab-${index}:1111111${index}-1111-4111-8111-111111111111`
    startWorker(handle, paneKey)
    end({ kind: 'operator_close' }, handle, paneKey)
  }

  expect(dock(true)).toEqual([[lost.id, 'failed', expect.any(String)]])
  expect(dock(false)).toEqual([[lost.id, 'failed', expect.any(String)]])
})

it('keeps a failure whose dispatch names no termination reason', () => {
  const worker = startWorker()
  db.failDispatch(worker.id, 'it ended', { workerProcessExited: true })

  expect(db.getDispatchContextById(worker.id)?.termination_reason).toBeNull()
  expect(dock(true)).toEqual([[worker.id, 'failed', expect.any(String)]])
  expect(dock(false)).toEqual([[worker.id, 'failed', expect.any(String)]])
})
