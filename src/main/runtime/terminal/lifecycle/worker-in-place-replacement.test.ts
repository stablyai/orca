import { rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { OrchestrationDb } from '../../orchestration/db/orchestration-db'
import { IN_PLACE_RESTART_RESUME_WAIT_MS } from '../../orchestration/workers/restart-resume/terminal-worker-restart-resume'
import {
  createRuntime,
  LEAF_ID,
  PANE_KEY,
  PTY_ID,
  TAB_ID,
  temporaryDirectories,
  TERMINAL_HANDLE,
  WORKTREE_ID
} from '../../orchestration/mailbox/terminal-pointer/orchestration-mailbox-notification-test-harness'
import type { OrcaRuntimeService } from '../../orca-runtime'

vi.mock('electron', () => ({
  app: { getPath: vi.fn(() => tmpdir()), isPackaged: false },
  BrowserWindow: { fromId: vi.fn(() => null) },
  ipcMain: { on: vi.fn(), removeListener: vi.fn() },
  webContents: { fromId: vi.fn(() => null) }
}))

const SESSION_ID = 'claude-session-1'

function seedReadyWorker(
  db: OrchestrationDb,
  options: { retained?: boolean; presence?: 'working' | 'resting' } = {}
): string {
  const run = db.createRun({
    objective: 'replace in place',
    coordinatorHandle: 'term_coordinator',
    coordinatorPaneKey: 'tab_coord:leaf_coord'
  })
  const task = db.createTask({ spec: 'work across restart', runId: run.id })
  const { dispatch } = db.createStartingWorkerDispatch({
    creator: { kind: 'system' },
    maxDepth: Number.MAX_SAFE_INTEGER,
    taskId: task.id,
    startOptions: { topology: 'current', agent: 'claude' }
  })
  db.prepareStartingWorkerAuthority({
    dispatchId: dispatch.id,
    handle: TERMINAL_HANDLE,
    paneKey: PANE_KEY,
    processIncarnation: `${PTY_ID}:mailbox-incarnation`,
    worktreeId: WORKTREE_ID,
    setupState: 'not_applicable',
    effects: [],
    terminalOwnership: 'created'
  })
  db.markWorkerDispatchReady(dispatch.id)
  db.db
    .prepare(
      `UPDATE worker_terminal_resources
          SET resume_session = ?, release_state = ?
        WHERE owner_dispatch_id = ?`
    )
    .run(
      JSON.stringify({
        agent: 'claude',
        providerSession: { key: 'session_id', id: SESSION_ID },
        connectionId: null
      }),
      options.retained ? 'retained' : 'not_requested',
      dispatch.id
    )
  db.db
    .prepare('INSERT INTO worker_presence (dispatch_id, presence, generation) VALUES (?, ?, 1)')
    .run(dispatch.id, options.presence ?? 'resting')
  return dispatch.id
}

async function replacePaneWithNewProcess(
  runtime: OrcaRuntimeService,
  nextPtyId: string,
  nextIncarnationId: string
): Promise<void> {
  runtime.registerPty(nextPtyId, WORKTREE_ID, null, {
    tabId: TAB_ID,
    leafId: LEAF_ID,
    incarnationId: nextIncarnationId,
    agentLaunchAuthority: {
      launchToken: `launch-${nextPtyId}`,
      launchAgent: 'claude'
    }
  })
  await runtime.syncWindowGraph(1, {
    tabs: [
      {
        tabId: TAB_ID,
        worktreeId: WORKTREE_ID,
        title: 'Claude',
        activeLeafId: LEAF_ID,
        layout: null
      }
    ],
    leaves: [
      {
        tabId: TAB_ID,
        worktreeId: WORKTREE_ID,
        leafId: LEAF_ID,
        paneRuntimeId: 1,
        ptyId: nextPtyId
      }
    ]
  })
}

function restartResumeOf(runtime: OrcaRuntimeService): {
  observePaneAgents: (sessions: readonly { paneKey: string; sessionId: string }[]) => void
  isResumingThisStart: (dispatchId: string) => boolean
} {
  const value: unknown = Reflect.get(runtime, 'terminalWorkerRestartResume')
  if (
    typeof value === 'object' &&
    value !== null &&
    'observePaneAgents' in value &&
    'isResumingThisStart' in value
  ) {
    const observe = value.observePaneAgents
    const isResuming = value.isResumingThisStart
    if (typeof observe === 'function' && typeof isResuming === 'function') {
      return {
        observePaneAgents: (sessions) => {
          observe.call(value, sessions)
        },
        isResumingThisStart: (dispatchId) => Boolean(isResuming.call(value, dispatchId))
      }
    }
  }
  throw new Error('terminalWorkerRestartResume missing on runtime')
}

function reportResumedAgent(runtime: OrcaRuntimeService): void {
  restartResumeOf(runtime).observePaneAgents([{ paneKey: PANE_KEY, sessionId: SESSION_ID }])
}

describe('terminal worker Dispatch across in-place pane replacement', () => {
  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
    for (const directory of temporaryDirectories.splice(0)) {
      rmSync(directory, { recursive: true, force: true })
    }
  })

  it('keeps a retained worker bound across two flagged replacements and increments consumer generation', async () => {
    const db = new OrchestrationDb(':memory:')
    try {
      const { runtime } = await createRuntime(db, { launchAgent: 'claude' })
      const dispatchId = seedReadyWorker(db, { retained: true })
      const initialGeneration = db.getDispatchContextById(dispatchId)!.consumer_generation

      // First replacement: SessionEnd arrives before PTY exit, then the new process binds.
      const settleFirst = runtime.intentionalPtyStops.mark(
        PTY_ID,
        'replaced-resume',
        'mailbox-incarnation'
      )
      runtime.observeWorkerAgentExit(PANE_KEY)
      expect(db.getDispatchContextById(dispatchId)?.status).toBe('dispatched')

      await runtime.onPtyExit(PTY_ID, 0, 'mailbox-incarnation', { hostExitConfirmed: true })
      settleFirst(true)
      expect(db.getDispatchContextById(dispatchId)?.status).toBe('dispatched')
      expect(db.getWorkerDispatch(dispatchId)?.stage).not.toBe('restart_resumed')
      expect(db.getWorkerDispatch(dispatchId)?.stage).not.toBe('restart_offered')

      await replacePaneWithNewProcess(runtime, 'pty-replacement-1', 'incarnation-1')
      // A late agent-exit hook while still held must not fail the Dispatch.
      runtime.observeWorkerAgentExit(PANE_KEY)
      expect(db.getDispatchContextById(dispatchId)?.status).toBe('dispatched')

      reportResumedAgent(runtime)
      await vi.waitFor(() =>
        expect(db.getDispatchContextById(dispatchId)?.process_incarnation).toBe(
          'pty-replacement-1:incarnation-1'
        )
      )
      expect(db.getDispatchContextById(dispatchId)?.consumer_generation).toBe(initialGeneration + 1)
      expect(db.getWorkerTerminalResourceByOwner(dispatchId)?.release_state).toBe('retained')
      expect(db.getWorkerTerminalResourceByOwner(dispatchId)?.process_incarnation).toBe(
        'pty-replacement-1:incarnation-1'
      )

      // Second replacement binds again without being blocked by a restart stage.
      const settleSecond = runtime.intentionalPtyStops.mark(
        'pty-replacement-1',
        'replaced-resume',
        'incarnation-1'
      )
      await runtime.onPtyExit('pty-replacement-1', 0, 'incarnation-1', { hostExitConfirmed: true })
      settleSecond(true)
      expect(db.getDispatchContextById(dispatchId)?.status).toBe('dispatched')

      await replacePaneWithNewProcess(runtime, 'pty-replacement-2', 'incarnation-2')
      reportResumedAgent(runtime)
      await vi.waitFor(() =>
        expect(db.getDispatchContextById(dispatchId)?.process_incarnation).toBe(
          'pty-replacement-2:incarnation-2'
        )
      )
      expect(db.getDispatchContextById(dispatchId)?.consumer_generation).toBe(initialGeneration + 2)
      expect(db.getWorkerTerminalResourceByOwner(dispatchId)?.release_state).toBe('retained')
      // In-place replacements must not accumulate in startup-recovery's resumed set.
      expect(restartResumeOf(runtime).isResumingThisStart(dispatchId)).toBe(false)
    } finally {
      db.close()
    }
  })

  it('fails an unflagged replaced exit immediately as today', async () => {
    const db = new OrchestrationDb(':memory:')
    try {
      const { runtime } = await createRuntime(db, { launchAgent: 'claude' })
      const dispatchId = seedReadyWorker(db)
      const settle = runtime.intentionalPtyStops.mark(PTY_ID, 'replaced', 'mailbox-incarnation')
      await runtime.onPtyExit(PTY_ID, 0, 'mailbox-incarnation', { hostExitConfirmed: true })
      settle(true)
      expect(db.getDispatchContextById(dispatchId)?.status).toBe('failed')
    } finally {
      db.close()
    }
  })

  it('does not rebind a Dispatch that settled while held for replacement', async () => {
    const db = new OrchestrationDb(':memory:')
    try {
      const { runtime } = await createRuntime(db, { launchAgent: 'claude' })
      const dispatchId = seedReadyWorker(db, { retained: true })
      const settle = runtime.intentionalPtyStops.mark(
        PTY_ID,
        'replaced-resume',
        'mailbox-incarnation'
      )
      await runtime.onPtyExit(PTY_ID, 0, 'mailbox-incarnation', { hostExitConfirmed: true })
      settle(true)

      db.completeDispatch(dispatchId)
      await replacePaneWithNewProcess(runtime, 'pty-replacement-late', 'incarnation-late')
      reportResumedAgent(runtime)
      await new Promise((resolve) => setTimeout(resolve, 0))

      const ctx = db.getDispatchContextById(dispatchId)!
      expect(ctx.status).toBe('completed')
      expect(ctx.process_incarnation).toBe(`${PTY_ID}:mailbox-incarnation`)
    } finally {
      db.close()
    }
  })

  it('replays a deferred agent exit when an in-flight replaced-resume stop fails', async () => {
    const db = new OrchestrationDb(':memory:')
    try {
      const { runtime } = await createRuntime(db, { launchAgent: 'claude' })
      const dispatchId = seedReadyWorker(db, { retained: true })
      const settle = runtime.intentionalPtyStops.mark(
        PTY_ID,
        'replaced-resume',
        'mailbox-incarnation'
      )
      runtime.observeWorkerAgentExit(PANE_KEY)
      expect(db.getDispatchContextById(dispatchId)?.status).toBe('dispatched')

      settle(false)
      expect(db.getDispatchContextById(dispatchId)?.status).toBe('failed')
    } finally {
      db.close()
    }
  })

  it('fails the Dispatch once the hold expires if the replacement agent never comes up', async () => {
    vi.useFakeTimers()
    const db = new OrchestrationDb(':memory:')
    try {
      const { runtime } = await createRuntime(db, { launchAgent: 'claude' })
      const dispatchId = seedReadyWorker(db)
      const settle = runtime.intentionalPtyStops.mark(
        PTY_ID,
        'replaced-resume',
        'mailbox-incarnation'
      )
      await runtime.onPtyExit(PTY_ID, 0, 'mailbox-incarnation', { hostExitConfirmed: true })
      settle(true)
      expect(db.getDispatchContextById(dispatchId)?.status).toBe('dispatched')

      await vi.advanceTimersByTimeAsync(IN_PLACE_RESTART_RESUME_WAIT_MS)
      expect(db.getDispatchContextById(dispatchId)?.status).toBe('failed')
    } finally {
      db.close()
    }
  })
})
