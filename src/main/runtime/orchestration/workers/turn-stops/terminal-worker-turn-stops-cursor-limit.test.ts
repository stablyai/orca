import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AgentStatusIpcPayload } from '#shared/agent-status/contracts/agent-status-ipc-payload'
import type { AgentPaneChange } from '../../../../agent-hooks/observations/agent-transition-detector'
import type { HeadlessTerminalRow } from '../../../../daemon/emulation/headless-terminal-rows'
import { projectTerminalRows } from '../../../../daemon/emulation/terminal-screen-projection'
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

function createRunWithDispatch(database: OrchestrationDb) {
  const run = database.runs.createRun({
    objective: 'run a Cursor worker',
    coordinatorHandle: 'coordinator',
    coordinatorPaneKey: 'coordinator-tab:coordinator-leaf'
  })
  const task = database.tasks.createTask({ spec: 'inspect a file', runId: run.id })
  const { dispatch } = database.workerStarts.createStartingWorkerDispatch({
    creator: { kind: 'system' },
    maxDepth: 10,
    taskId: task.id,
    startOptions: { topology: 'current', agent: 'cursor' }
  })
  database.workerAuthority.prepareStartingWorkerAuthority({
    dispatchId: dispatch.id,
    handle: PTY_ID,
    paneKey: PANE_KEY,
    processIncarnation: `incarnation:${PTY_ID}`,
    worktreeId: 'wt-1',
    terminalOwnership: 'created',
    effects: [],
    setupState: 'not_applicable'
  })
  database.workerDispatches.markWorkerDispatchReady(dispatch.id)
  return run
}

const erroredChange: AgentPaneChange = {
  kind: 'moved',
  paneKey: PANE_KEY,
  workspace: { worktreeId: 'wt-1', sshHostId: null },
  from: 'working',
  to: 'done',
  at: NOW,
  transition: 'errored'
}

describe('Cursor terminal worker quota stops', () => {
  it.each([false, true])(
    'classifies a projected Cursor stop (quoted tool output: %s)',
    async (quoted) => {
      const database = (db = new OrchestrationDb(':memory:'))
      const run = createRunWithDispatch(database)
      const row: AgentStatusIpcPayload = {
        agentType: 'cursor',
        state: 'done',
        prompt: '',
        paneKey: PANE_KEY,
        connectionId: null,
        receivedAt: NOW,
        stateStartedAt: NOW - 1000,
        ...(quoted && {
          lastAssistantMessageIsToolOutput: true,
          lastAssistantMessage: 'Weekly usage limit reached. It resets in 1 day.'
        }),
        mainAgent: { state: 'done', outcome: 'failure', stateStartedAt: NOW - 1000 }
      }
      const projected = projectTerminalRows(
        [
          '  Cursor Agent',
          '  Working on task',
          '',
          '  → Plan, search, build anything',
          quoted
            ? '  Weekly usage limit reached. It resets in 1 day.'
            : '  Error: Weekly usage limit reached. It resets in 1 day.'
        ].map((text): HeadlessTerminalRow => ({
          text,
          metadata: { wrapped: false, trailingSpaces: 0 }
        })),
        15
      )
      const readScreen = vi.fn(async () => ({
        handle: PTY_ID,
        status: 'running' as const,
        tail: projected.lines,
        tailRows: projected.tailRows,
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
      stops.observe(erroredChange)
      const reports = () => database.runDeliveries.getUnreadRunMailbox(run.id, 20, ['escalation'])
      for (let turn = 0; turn < 20 && reports().length === 0; turn += 1) {
        await new Promise((resolve) => setImmediate(resolve))
      }

      expect(readScreen).toHaveBeenCalledTimes(1)
      expect(readScreen).toHaveBeenCalledWith(PTY_ID)
      expect(projected.lines).not.toContain('')
      const report: unknown = JSON.parse(reports()[0]?.payload ?? '{}')
      if (quoted) {
        expect(report).toMatchObject({ stopReason: 'errored' })
        expect(report).not.toHaveProperty('failureKind')
        expect(report).not.toHaveProperty('resetsAt')
        expect(reports()[0]?.body).toContain('Weekly usage limit reached')
        return
      }
      expect(report).toMatchObject({
        failureKind: 'usageLimitReached',
        agent: 'cursor',
        resetsAt: new Date(NOW - 1000 + DAY_MS).toISOString(),
        error: 'Cursor hit its weekly limit.'
      })
    }
  )

  it('uses the latest same-turn hook row when the screen omits the quota notice', async () => {
    const database = (db = new OrchestrationDb(':memory:'))
    const run = createRunWithDispatch(database)
    const workingRow: AgentStatusIpcPayload = {
      agentType: 'cursor',
      state: 'working',
      prompt: '',
      paneKey: PANE_KEY,
      connectionId: null,
      receivedAt: NOW,
      stateStartedAt: NOW - 1000,
      mainAgent: { state: 'working', stateStartedAt: NOW - 1000 }
    }
    const stopRow: AgentStatusIpcPayload = {
      ...workingRow,
      state: 'done',
      mainAgent: { state: 'done', outcome: 'failure', stateStartedAt: NOW - 1000 }
    }
    const latestRow: AgentStatusIpcPayload = {
      ...stopRow,
      lastAssistantMessage: 'Weekly usage limit reached. It resets in 1 day.'
    }
    let currentRow = workingRow
    const timers: (() => void)[] = []
    const projected = projectTerminalRows(
      ['  Cursor Agent', '', '  Error: command failed', '  → Plan, search, build anything'].map(
        (text): HeadlessTerminalRow => ({
          text,
          metadata: { wrapped: false, trailingSpaces: 0 }
        })
      ),
      15
    )
    const readScreen = vi.fn(async () => ({
      handle: PTY_ID,
      status: 'running' as const,
      tail: projected.lines,
      tailRows: projected.tailRows,
      truncated: false,
      nextCursor: null
    }))
    const stops = new TerminalWorkerTurnStops({
      getDb: () => database,
      getHandle: () => PTY_ID,
      getProcessIncarnation: (handle) => `incarnation:${handle}`,
      readHookRow: () => currentRow,
      readScreen,
      setTimer: (run) => {
        timers.push(run)
        return { cancel: () => {} }
      },
      takeOpenApproval: async () => null,
      markApprovalReported: () => {},
      isWaitingForMail: () => false,
      notify: () => {}
    })
    stops.observe({
      kind: 'seeded',
      paneKey: PANE_KEY,
      workspace: { worktreeId: 'wt-1', sshHostId: null },
      phase: 'working',
      at: NOW
    })
    currentRow = stopRow
    stops.observe(erroredChange)
    expect(timers).toHaveLength(1)

    currentRow = latestRow
    timers[0]()
    const reports = () => database.runDeliveries.getUnreadRunMailbox(run.id, 20, ['escalation'])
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
