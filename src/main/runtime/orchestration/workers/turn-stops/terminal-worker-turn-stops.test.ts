import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { AgentTransitionDetector } from '../../../../agent-hooks/observations/agent-transition-detector'
import { AgentHookServer } from '../../../../agent-hooks/server/agent-hook-server'
import { OrchestrationDb } from '../../db/orchestration-db'
import { createRootDispatch } from '../../db/root-dispatch-test-fixture'
import {
  makeRow,
  movedToDone,
  NOW
} from '../../../terminal/recovery/terminal-usage-limit.test-fixture'
import { terminalRequestError } from './terminal-request-error'
import { observeWorker } from './worker-presence-report'
import { TerminalWorkerTurnStops } from './terminal-worker-turn-stops'

vi.mock('../../../../telemetry/client', () => ({ track: vi.fn() }))
vi.mock('../../../../telemetry/cohort-classifier', () => ({ getCohortAtEmit: () => ({}) }))

const PANE_KEY = 'tab-1:11111111-1111-4111-8111-111111111111'
const HANDLE = 'term_worker'

let db: OrchestrationDb
let server: AgentHookServer
let runId: string
let quietTimers: Set<() => void>
let stopOrca: () => void

function startOrca(row?: ReturnType<typeof makeRow>, incarnation: string | null = null) {
  const detector = new AgentTransitionDetector({
    resolveTabWorktreeId: () => 'repo::/w',
    subscribeToPtyExit: () => () => {},
    now: () => 0
  })
  const stops = new TerminalWorkerTurnStops({
    getDb: () => db,
    isWaitingForMail: () => false,
    notify: () => {},
    readHookRow: (paneKey) => row ?? detector.latestRow(paneKey),
    setTimer: (run) => {
      quietTimers.add(run)
      return { cancel: () => quietTimers.delete(run) }
    },
    getHandle: () => HANDLE,
    getProcessIncarnation: () => incarnation,
    awaitLimitSwitch: () =>
      row ? Promise.resolve({ outcome: 'unmoved', mayContinue: true }) : null,
    readScreen: async () => {
      throw new Error('disconnected')
    },
    takeOpenApproval: async () => null,
    markApprovalReported: () => {}
  })
  detector.subscribe((change) => stops.observe(change))
  stopOrca = detector.attach(server)
  return stops
}

beforeEach(() => {
  db = new OrchestrationDb(':memory:')
  server = new AgentHookServer()
  quietTimers = new Set()
  runId = db.createRun({
    objective: 'work',
    coordinatorHandle: 'term_coordinator',
    coordinatorPaneKey: 'tab-0:22222222-2222-4222-8222-222222222222'
  }).id
  createRootDispatch(db, db.createTask({ spec: 'read', runId }).id, HANDLE, PANE_KEY)
  startOrca()
})

afterEach(() => {
  stopOrca()
  server.stop()
  db.close()
})

function agentReports(
  state: 'working' | 'waiting' | 'done',
  { prompt = 'go', interrupted }: { prompt?: string; interrupted?: true } = {}
): void {
  server.ingestTerminalStatus({
    paneKey: PANE_KEY,
    tabId: 'tab-1',
    worktreeId: 'repo::/w',
    payload: { state, prompt, agentType: 'pi', interrupted, lastAssistantMessage: 'Done.' }
  })
}

it.each<[string, string[], () => void]>([
  [
    'alerts when the turn after an interrupted one ends silently',
    ['Worker stopped without reporting'],
    () => {
      agentReports('done', { interrupted: true })
      agentReports('working', { prompt: 'next' })
    }
  ],
  [
    'keeps the report of a run that posts a milestone done and carries on',
    [],
    () => {
      agentReports('done')
      agentReports('working')
    }
  ],
  [
    'keeps the report of a turn that resumes from a prompt',
    [],
    () => {
      agentReports('waiting')
      agentReports('working')
    }
  ],
  [
    'keeps the report of a turn restored after a restart',
    [],
    () => {
      stopOrca()
      startOrca()
    }
  ],
  [
    'keeps the report of a turn whose pane moves to another tab',
    [],
    () => server.transferPaneAuthority(PANE_KEY, PANE_KEY.replace('tab-1', 'tab-9'))
  ]
])('%s', (_name, alerts, resume) => {
  agentReports('working')
  db.insertMessage({ from: HANDLE, to: `run:${runId}`, subject: 'Step 1', type: 'status', runId })

  resume()
  agentReports('done')
  quietTimers.forEach((run) => run())

  const escalations = db.getUnreadRunMailbox(runId, 10, ['escalation'])
  expect(escalations.map((mail) => mail.subject)).toEqual(alerts)
})

it.each(['child work', 'restart'])(
  'reports each terminal usage limit once across %s',
  async (via) => {
    stopOrca()
    const row = makeRow({ paneKey: PANE_KEY })
    let stops = startOrca(row, 'pty:1')
    await stops.reportRestingPane(PANE_KEY, true)
    const reports = () => db.getUnreadRunMailbox(runId, 10, ['escalation'])
    expect(reports()).toHaveLength(1)

    if (via === 'child work') {
      row.state = 'working'
      row.stateStartedAt = NOW
    } else {
      stopOrca()
      stops = startOrca(row)
    }
    await stops.reportRestingPane(PANE_KEY)
    expect(reports()).toHaveLength(1)

    const failure = row.mainAgent!
    row.state = 'working'
    row.mainAgent = { state: 'working', stateStartedAt: NOW }
    stops.observe(movedToDone({ paneKey: PANE_KEY, from: 'done', to: 'working', transition: null }))
    row.state = 'done'
    row.stateStartedAt = NOW + 1
    row.mainAgent = { ...failure, stateStartedAt: NOW + 1 }
    await stops.reportRestingPane(PANE_KEY)
    expect(reports()).toHaveLength(2)

    // A restored pane can miss the working edge between two stops.
    row.stateStartedAt = NOW + 2
    row.mainAgent = { ...failure, stateStartedAt: NOW + 2 }
    await stops.reportRestingPane(PANE_KEY)
    expect(reports()).toHaveLength(3)
  }
)

it('reports only the next limit when a terminal survives an upgrade', async () => {
  const row = makeRow({ paneKey: PANE_KEY })
  const dispatch = db.getActiveDispatchForTerminal(HANDLE, PANE_KEY)!
  const reports = () => db.getUnreadRunMailbox(runId, 10, ['escalation'])
  observeWorker(
    db,
    { kind: 'local', dispatch },
    {
      presence: 'at-rest',
      fence: `pty:1:${row.stateStartedAt}`,
      legacyStopKey: `${PANE_KEY}:${row.stateStartedAt}`,
      rest: {
        from: HANDLE,
        reason: 'errored',
        lastOutput: undefined,
        requestError: terminalRequestError(row)!
      }
    },
    { getDb: () => db, isWaitingForMail: () => false, notify: () => {} }
  )
  expect(reports()).toHaveLength(1)

  stopOrca()
  const stops = startOrca(row, 'pty:1')
  await stops.reportRestingPane(PANE_KEY)
  expect(reports()).toHaveLength(1)

  row.stateStartedAt = NOW
  row.mainAgent = { ...row.mainAgent!, stateStartedAt: NOW }
  await stops.reportRestingPane(PANE_KEY)
  expect(reports()).toHaveLength(2)
})
