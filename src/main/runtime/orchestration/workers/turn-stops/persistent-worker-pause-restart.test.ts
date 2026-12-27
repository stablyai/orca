import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { AgentTransitionDetector } from '../../../../agent-hooks/observations/agent-transition-detector'
import { AgentHookServer } from '../../../../agent-hooks/server/agent-hook-server'
import { OrchestrationDb } from '../../db/orchestration-db'
import { createRootDispatch } from '../../db/root-dispatch-test-fixture'
import {
  declarePersistentWorkerIdle,
  markPersistentWorker,
  persistentWorkerPausedSql
} from '../../db/worker-presence/persistent-worker-store'
import { reportWorkerStopsAcrossRestart } from './restart-worker-stop-report'
import { TerminalWorkerTurnStops } from './terminal-worker-turn-stops'

vi.mock('../../../../telemetry/client', () => ({ track: vi.fn() }))
vi.mock('../../../../telemetry/cohort-classifier', () => ({ getCohortAtEmit: () => ({}) }))

const PANE_KEY = 'tab-1:11111111-1111-4111-8111-111111111111'

let db: OrchestrationDb
let server: AgentHookServer
let dispatchId: string
let quietTimers: (() => void)[]
let stopOrca = (): void => {}

/** One run of the app: fresh observers over the same database and agent status rows. */
function startOrca(processIncarnation: string) {
  stopOrca()
  const detector = new AgentTransitionDetector({
    resolveTabWorktreeId: () => 'repo::/w',
    subscribeToPtyExit: () => () => {},
    now: () => 0
  })
  const reportDeps = { getDb: () => db, isWaitingForMail: () => false, notify: () => {} }
  const stops = new TerminalWorkerTurnStops({
    ...reportDeps,
    readHookRow: (paneKey) => detector.latestRow(paneKey),
    setTimer: (run) => {
      quietTimers.push(run)
      return { cancel: () => quietTimers.splice(quietTimers.indexOf(run), 1) }
    },
    getHandle: () => 'term_worker',
    getProcessIncarnation: () => processIncarnation,
    readScreen: async () => {
      throw new Error('disconnected')
    },
    takeOpenApproval: async () => null,
    markApprovalReported: () => {}
  })
  detector.subscribe((change) => stops.observe(change))
  stopOrca = detector.attach(server)
  return () =>
    reportWorkerStopsAcrossRestart({
      db,
      reportDeps,
      reportRestingPane: (paneKey) => stops.reportRestingPane(paneKey),
      reportUnconfirmedStart: async () => {},
      chats: null
    })
}

function agentReports(state: 'working' | 'done'): void {
  server.ingestTerminalStatus({
    paneKey: PANE_KEY,
    tabId: 'tab-1',
    worktreeId: 'repo::/w',
    payload: { state, prompt: 'go', agentType: 'pi', lastAssistantMessage: 'Waiting.' }
  })
}

const reports = () =>
  db.db
    .prepare("SELECT subject FROM messages WHERE to_handle != 'term_worker'")
    .all()
    .map((row) => row.subject)

const paused = () =>
  db.db.prepare(`SELECT ${persistentWorkerPausedSql('?')} AS paused`).get(dispatchId)?.paused === 1

beforeEach(async () => {
  db = new OrchestrationDb(':memory:')
  server = new AgentHookServer()
  quietTimers = []
  const runId = db.createRun({
    objective: 'long objective',
    coordinatorHandle: 'term_coordinator',
    coordinatorPaneKey: 'tab-0:22222222-2222-4222-8222-222222222222'
  }).id
  const task = db.createTask({ spec: 'ongoing area', runId })
  dispatchId = createRootDispatch(db, task.id, 'term_worker', PANE_KEY).id
  markPersistentWorker(db, dispatchId)
  startOrca('runtime-1:pty:0')
  agentReports('working')
  declarePersistentWorkerIdle(db, dispatchId)
  agentReports('done')
  quietTimers.splice(0).forEach((run) => run())
  await vi.waitFor(() => expect(paused()).toBe(true))
})

afterEach(() => {
  stopOrca()
  stopOrca = () => {}
  server.stop()
  db.close()
})

it.each([
  ['the same', 'runtime-1:pty:0'],
  // A terminal with no PTY incarnation is fenced by the app run, and a rebind names a new process.
  ['another', 'runtime-2:pty:0']
])('stays paused and quiet when a restart sees the pause under %s process', async (_, process) => {
  await startOrca(process)()

  expect(reports()).toEqual([])
  expect(paused()).toBe(true)
})
