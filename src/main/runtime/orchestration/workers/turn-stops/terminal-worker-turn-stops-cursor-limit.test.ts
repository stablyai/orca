import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AgentStatusIpcPayload } from '../../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import type { AgentPaneChange } from '../../../../agent-hooks/observations/agent-transition-detector'
import { OrchestrationDb } from '../../db/orchestration-db'
import { TerminalWorkerTurnStops } from './terminal-worker-turn-stops'

const NOW = Date.UTC(2026, 11, 8, 18, 0, 0)
const DAY_MS = 24 * 60 * 60 * 1000
const PANE_KEY = 'tab-1:leaf-1'
const PTY_ID = 'pty-cursor-1'

let db: OrchestrationDb | undefined

afterEach(() => {
  db?.close()
  db = undefined
})

describe('Cursor terminal worker quota stops', () => {
  it('escalates a Cursor quota stop from the stop screen as usageLimitReached', async () => {
    const database = (db = new OrchestrationDb(':memory:'))
    const row: AgentStatusIpcPayload = {
      agentType: 'cursor',
      state: 'done',
      prompt: '',
      paneKey: PANE_KEY,
      connectionId: null,
      receivedAt: NOW,
      stateStartedAt: NOW - 1000,
      mainAgent: { state: 'done', outcome: 'failure', stateStartedAt: NOW - 1000 }
    }
    const run = database.createRun({
      objective: 'run a Cursor worker',
      coordinatorHandle: 'coordinator',
      coordinatorPaneKey: 'coordinator-tab:coordinator-leaf'
    })
    const task = database.createTask({ spec: 'inspect a file', runId: run.id })
    const { dispatch } = database.createStartingWorkerDispatch({
      creator: { kind: 'system' },
      maxDepth: 10,
      taskId: task.id,
      startOptions: { topology: 'current', agent: 'cursor' }
    })
    database.prepareStartingWorkerAuthority({
      dispatchId: dispatch.id,
      handle: PTY_ID,
      paneKey: PANE_KEY,
      processIncarnation: `incarnation:${PTY_ID}`,
      worktreeId: 'wt-1',
      terminalOwnership: 'created',
      effects: [],
      setupState: 'not_applicable'
    })
    database.markWorkerDispatchReady(dispatch.id)

    const readScreen = vi.fn(async () => ({
      handle: PTY_ID,
      status: 'running' as const,
      tail: ['  Cursor Agent', 'Error: Weekly usage limit reached. It resets in 1 day.', '  → '],
      truncated: false,
      nextCursor: null
    }))
    const stops = new TerminalWorkerTurnStops({
      getDb: () => database,
      getHandle: () => PTY_ID,
      getProcessIncarnation: (handle) => `incarnation:${handle}`,
      readHookRow: () => row,
      readScreen,
      setTimer: (run, delay) => {
        const timer = setTimeout(run, delay)
        timer.unref?.()
        return { cancel: () => clearTimeout(timer) }
      },
      takeOpenApproval: async () => null,
      markApprovalReported: () => {},
      isWaitingForMail: () => false,
      notify: () => {}
    })
    const change: AgentPaneChange = {
      kind: 'moved',
      paneKey: PANE_KEY,
      workspace: { worktreeId: 'wt-1', sshHostId: null },
      from: 'working',
      to: 'done',
      at: NOW,
      transition: 'errored'
    }
    stops.observe(change)
    const reports = () => database.getUnreadRunMailbox(run.id, 20, ['escalation'])
    for (let turn = 0; turn < 20 && reports().length === 0; turn += 1) {
      await new Promise((resolve) => setImmediate(resolve))
    }

    expect(readScreen).toHaveBeenCalledTimes(1)
    expect(readScreen).toHaveBeenCalledWith(PTY_ID)
    const report: unknown = JSON.parse(reports()[0]?.payload ?? '{}')
    expect(report).toMatchObject({
      failureKind: 'usageLimitReached',
      agent: 'cursor',
      resetsAt: new Date(NOW - 1000 + DAY_MS).toISOString(),
      error: 'Cursor hit its weekly limit.'
    })
  })
})
