import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { OrchestrationDb } from '../db/orchestration-db'
import { readWorkerDock } from './worker-dock-read'
import { refreshWorkerDockActivity } from './worker-dock-activity'
import { AgentHookServer } from '../../../agent-hooks/server/agent-hook-server'
import {
  buildBody,
  PANE,
  postHookEvent
} from '../../../agent-hooks/server/testing/server.test-fixtures'

vi.mock('../../../telemetry/client', () => ({ track: vi.fn() }))
vi.mock('../../../telemetry/cohort-classifier', () => ({ getCohortAtEmit: () => ({}) }))

const session = '11111111-1111-4111-8111-111111111111'
const party = `orca_session_id:${session}`
const START = 1794657600000
const MINUTE = 60_000
let db: OrchestrationDb
let server: AgentHookServer
let root: string
let dispatchId: string

beforeEach(async () => {
  vi.useFakeTimers({ now: START, toFake: ['Date'] })
  db = new OrchestrationDb(':memory:')
  root = mkdtempSync(join(tmpdir(), 'dock-clock-'))
  server = new AgentHookServer()
  await server.start({ env: 'production', userDataPath: join(root, 'orca') })
  const task = db.tasks.createTask({ runId: 'run_legacy_local', spec: 'Verify journal writes' })
  const { dispatch } = db.workerStarts.createStartingWorkerDispatch({
    creator: { kind: 'system' },
    maxDepth: 10,
    taskId: task.id,
    startOptions: { agent: 'codex' }
  })
  dispatchId = dispatch.id
  db.db
    .prepare(
      `UPDATE dispatch_contexts SET creator_orca_session_id = ?, assignee_handle = 'term_worker',
        assignee_pane_key = ?, process_incarnation = 'incarnation' WHERE id = ?`
    )
    .run(session, PANE, dispatchId)
  db.db
    .prepare("UPDATE worker_dispatches SET state = 'ready' WHERE dispatch_id = ?")
    .run(dispatchId)
})
afterEach(() => {
  server.stop()
  db.close()
  rmSync(root, { recursive: true, force: true })
  vi.useRealTimers()
})

async function hookAt(minute: number, agent: string, payload: Record<string, unknown>) {
  vi.setSystemTime(START + minute * MINUTE)
  const response = await postHookEvent(server, buildBody(payload), `/hook/${agent}`)
  expect(response.status).toBe(204)
}

/** What a dock opened at `minute` shows, in minutes since the worker started. */
function dockAt(minute: number) {
  vi.setSystemTime(START + minute * MINUTE)
  refreshWorkerDockActivity(db, party, {
    readAgentStatusOfPanes: () => server.getStatusSnapshotForPane(PANE).slice(0, 1),
    readObservedAgentStatusPaneIdentityFn: () => ({
      kind: 'observed',
      dispatchId,
      terminalHandle: 'term_worker',
      processIncarnation: 'incarnation'
    }),
    getAgentStatusTerminalHandleForPaneKey: () => 'term_worker',
    getTerminalProcessIncarnation: () => 'incarnation'
  })
  const row = readWorkerDock(db, { party, direction: 'around' }).rows[0]!
  return {
    state: row.state,
    changed: (row.changedAt! - START) / MINUTE,
    started: (row.startedAt! - START) / MINUTE
  }
}

it('dates a turn and a background wait the closed dock never saw from when they began', async () => {
  const session_id = '11111111-2222-4333-8444-666666666666'
  await hookAt(0, 'claude', {
    session_id,
    hook_event_name: 'UserPromptSubmit',
    prompt: 'Start the release'
  })
  expect(dockAt(1)).toMatchObject({ state: 'running', started: 0 })

  await hookAt(2, 'claude', {
    session_id,
    hook_event_name: 'Stop',
    background_tasks: [{ id: 'b1', type: 'local_bash', status: 'running', command: 'sleep 60' }]
  })
  expect(dockAt(4)).toMatchObject({ state: 'idle', changed: 2 })

  // The row stays `working` through the wait, so only the turn's own start tells the two apart.
  await hookAt(5, 'claude', {
    session_id,
    hook_event_name: 'UserPromptSubmit',
    prompt: 'Follow up'
  })
  expect(dockAt(9)).toMatchObject({ state: 'running', started: 5 })

  await hookAt(10, 'claude', { session_id, hook_event_name: 'Stop' })
  expect(dockAt(11)).toMatchObject({ state: 'idle', started: 5 })
})

it('keeps one Antigravity turn’s age through its model calls and restarts it for a new prompt', async () => {
  const conversationId = '33333333-3333-4333-8333-333333333333'
  const invoke = (minute: number, prompt: string) =>
    hookAt(minute, 'antigravity', {
      hook_event_name: 'PreInvocation',
      conversationId,
      prompt
    })
  await invoke(0, 'Investigate the bug')
  expect(dockAt(1)).toEqual({ state: 'running', changed: 0, started: 0 })
  await invoke(3, 'Investigate the bug')
  expect(dockAt(4)).toEqual({ state: 'running', changed: 0, started: 0 })
  await invoke(6, 'Now fix it')
  expect(dockAt(7)).toEqual({ state: 'running', changed: 0, started: 6 })
})
