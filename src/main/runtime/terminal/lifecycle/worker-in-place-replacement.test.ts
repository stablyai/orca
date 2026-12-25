import { SESSION_ID, seedReadyWorker } from './worker-in-place-replacement.test-fixture'
import * as limit from '../recovery/terminal-usage-limit.test-fixture'
import { restartCases } from '../recovery/terminal-usage-limit-restart-cases.test-fixture'
import { NATIVE_CHAT_USAGE_LIMIT_CONTINUE_MESSAGE } from '../../../../shared/native-chat/transcript/continuation/native-chat-usage-limit-cut'
import type { AutomaticSwitchAdapter } from '../../../providers/accounts/automatic-switch-adapter'
import type { OwnedMobileTerminalCreateOptions } from '../launch/mobile-terminal-create'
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
import { registerBoundPty } from '../layout/bind-first-pane.test-fixture'
import { AGENT_SESSION_RESTART_CONTINUATION_MESSAGE } from '../../../../shared/agent-session/lifecycle/stopping/agent-session-restart-continuation'

vi.mock('electron', () => ({
  app: { getPath: vi.fn(() => tmpdir()), isPackaged: false },
  BrowserWindow: { fromId: vi.fn(() => null) },
  ipcMain: { on: vi.fn(), removeListener: vi.fn() },
  webContents: { fromId: vi.fn(() => null) }
}))

const { expectRestartDatabase, observeTerminalLimit, NOW, restartMover } = limit
async function replacePaneWithNewProcess(
  runtime: OrcaRuntimeService,
  nextPtyId: string,
  nextIncarnationId: string,
  launchAgent: 'claude' | 'codex' = 'claude'
): Promise<void> {
  registerBoundPty(runtime, nextPtyId, WORKTREE_ID, null, {
    tabId: TAB_ID,
    leafId: LEAF_ID,
    incarnationId: nextIncarnationId,
    agentLaunchAuthority: {
      launchToken: `launch-${nextPtyId}`,
      launchAgent
    }
  })
  const graph = {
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
  }
  await runtime.syncWindowGraph(1, graph, { includeAgentSenders: false })
}

function reportResumedAgent(runtime: Awaited<ReturnType<typeof createRuntime>>['runtime']): void {
  runtime.restartResume.observePaneAgents([{ paneKey: PANE_KEY, sessionId: SESSION_ID }])
}

/** Main stops the pane's terminal for a window's restartPane (an account switch's Restart); its kill
 *  is not awaited, so the old terminal's exit may come before or after the replacement binds. */
function stopForMainRestart(
  runtime: Awaited<ReturnType<typeof createRuntime>>['runtime']
): ReturnType<typeof vi.fn> {
  vi.mocked(runtime['ptyController']!.kill).mockReturnValue(true)
  const deps = runtime.restartResume['deps']
  vi.spyOn(deps, 'waitForAgentReady').mockResolvedValue(true)
  const sendPrompt = vi.fn(async () => true)
  vi.spyOn(deps, 'sendPrompt').mockImplementation(sendPrompt)
  expect(mainRestartRun(runtime)?.stopBeforeWrite?.([PTY_ID])).toBe(true)
  return sendPrompt
}

function mainRestartRun(runtime: Awaited<ReturnType<typeof createRuntime>>['runtime']) {
  return runtime['layoutCommandRun']({
    type: 'restartPane',
    workspace: WORKTREE_ID,
    tabId: TAB_ID,
    paneKey: PANE_KEY
  })
}

function takeOverPaneHandle(runtime: OrcaRuntimeService): void {
  runtime.registerPreAllocatedHandleForPty('pty-restarted', TERMINAL_HANDLE)
  registerBoundPty(runtime, 'pty-restarted', WORKTREE_ID, null, {
    tabId: TAB_ID,
    leafId: LEAF_ID,
    incarnationId: 'incarnation-restarted',
    terminalHandle: TERMINAL_HANDLE,
    agentLaunchAuthority: { launchToken: 'launch-restarted', launchAgent: 'claude' }
  })
}

async function expectContinuedInNewProcess(
  db: OrchestrationDb,
  dispatchId: string,
  sendPrompt: ReturnType<typeof vi.fn>
): Promise<void> {
  await vi.waitFor(() =>
    expect(sendPrompt).toHaveBeenCalledWith(
      expect.any(String),
      AGENT_SESSION_RESTART_CONTINUATION_MESSAGE,
      `${dispatchId}:restart-continue`
    )
  )
  const dispatch = db.getDispatchContextById(dispatchId)
  expect(dispatch?.status).toBe('dispatched')
  expect(dispatch?.process_incarnation).toBe('pty-restarted:incarnation-restarted')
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
      expect(runtime.restartResume.isResumingThisStart(dispatchId)).toBe(false)
    } finally {
      db.close()
    }
  })

  it("keeps a working worker across main's restartPane when the old exit comes first", async () => {
    const db = new OrchestrationDb(':memory:')
    try {
      const { runtime } = await createRuntime(db, { launchAgent: 'claude' })
      const dispatchId = seedReadyWorker(db, { presence: 'working' })
      const sendPrompt = stopForMainRestart(runtime)
      // The killed Claude's end hook, then the kill's unconfirmed exit.
      runtime.observeWorkerAgentExit(PANE_KEY)
      await runtime.onPtyExit(PTY_ID, -1, 'mailbox-incarnation')
      expect(db.getDispatchContextById(dispatchId)?.status).toBe('dispatched')

      await replacePaneWithNewProcess(runtime, 'pty-restarted', 'incarnation-restarted')
      reportResumedAgent(runtime)
      await expectContinuedInNewProcess(db, dispatchId, sendPrompt)
    } finally {
      db.close()
    }
  })

  it.each([
    { order: 'before its resumed agent reports', bindFirst: false },
    { order: 'after its resumed agent took the Dispatch', bindFirst: true }
  ])(
    "keeps a working worker across main's restartPane when the old exit comes after the replacement starts, $order",
    async ({ bindFirst }) => {
      const db = new OrchestrationDb(':memory:')
      try {
        const { runtime } = await createRuntime(db, { launchAgent: 'claude' })
        const dispatchId = seedReadyWorker(db, { presence: 'working' })
        const sendPrompt = stopForMainRestart(runtime)
        await replacePaneWithNewProcess(runtime, 'pty-restarted', 'incarnation-restarted')
        if (bindFirst) {
          reportResumedAgent(runtime)
          await expectContinuedInNewProcess(db, dispatchId, sendPrompt)
        }
        await runtime.onPtyExit(PTY_ID, -1, 'mailbox-incarnation')
        expect(db.getDispatchContextById(dispatchId)?.status).toBe('dispatched')

        reportResumedAgent(runtime)
        await expectContinuedInNewProcess(db, dispatchId, sendPrompt)
        expect(sendPrompt).toHaveBeenCalledTimes(1)
      } finally {
        db.close()
      }
    }
  )

  it("keeps a working worker across main's restartPane when the replacement takes over the pane's handle", async () => {
    const db = new OrchestrationDb(':memory:')
    try {
      const { runtime } = await createRuntime(db, { launchAgent: 'claude' })
      const dispatchId = seedReadyWorker(db, { presence: 'working' })
      const sendPrompt = stopForMainRestart(runtime)
      await runtime.onPtyExit(PTY_ID, -1, 'mailbox-incarnation')
      // The old terminal ended before the start named its replacement: the pane's handle carries over.
      takeOverPaneHandle(runtime)
      reportResumedAgent(runtime)
      await expectContinuedInNewProcess(db, dispatchId, sendPrompt)

      // The old terminal's provider exit, after the synthetic one.
      await runtime.onPtyExit(PTY_ID, 0, 'mailbox-incarnation', { hostExitConfirmed: true })
      expect(db.getDispatchContextById(dispatchId)?.status).toBe('dispatched')
    } finally {
      db.close()
    }
  })

  it.each([
    { exit: 'its incarnation', incarnationId: 'mailbox-incarnation', movedTo: null },
    // An older relay reports none.
    { exit: 'no incarnation', incarnationId: null, movedTo: null },
    // Only a Dispatch on the live terminal that took the handle is that terminal's.
    {
      exit: 'its incarnation, the Dispatch on neither terminal',
      incarnationId: 'mailbox-incarnation',
      movedTo: 'pty-elsewhere:incarnation-elsewhere'
    }
  ])(
    'still fails a Dispatch the old process kept when a replacement takes over its handle, exit with $exit',
    async ({ incarnationId, movedTo }) => {
      const db = new OrchestrationDb(':memory:')
      try {
        const { runtime } = await createRuntime(db, { launchAgent: 'claude' })
        const dispatchId = seedReadyWorker(db, { presence: 'working' })
        if (movedTo) {
          db.db
            .prepare('UPDATE dispatch_contexts SET process_incarnation = ? WHERE id = ?')
            .run(movedTo, dispatchId)
        }
        runtime['terminalIdentity'].setPtyIncarnationId(
          runtime['ptysById'].get(PTY_ID)!,
          incarnationId
        )
        takeOverPaneHandle(runtime)
        await runtime.onPtyExit(PTY_ID, 0, incarnationId ?? undefined, { hostExitConfirmed: true })
        expect(db.getDispatchContextById(dispatchId)?.status).toBe('failed')
      } finally {
        db.close()
      }
    }
  )

  it("keeps a worker whose terminal had no handle issued yet across main's restartPane", async () => {
    const db = new OrchestrationDb(':memory:')
    try {
      const { runtime } = await createRuntime(db, { launchAgent: 'claude' })
      const dispatchId = seedReadyWorker(db, { presence: 'working' })
      runtime['terminalIdentity'].unbindPty(PTY_ID)
      const sendPrompt = stopForMainRestart(runtime)
      runtime.observeWorkerAgentExit(PANE_KEY)
      await runtime.onPtyExit(PTY_ID, -1, 'mailbox-incarnation')
      expect(db.getDispatchContextById(dispatchId)?.status).toBe('dispatched')

      await replacePaneWithNewProcess(runtime, 'pty-restarted', 'incarnation-restarted')
      reportResumedAgent(runtime)
      await expectContinuedInNewProcess(db, dispatchId, sendPrompt)
    } finally {
      db.close()
    }
  })

  it("keeps the worker when main's start after restartPane resumes its conversation", async () => {
    const db = new OrchestrationDb(':memory:')
    try {
      const { runtime } = await createRuntime(db, { launchAgent: 'claude' })
      const dispatchId = seedReadyWorker(db, { presence: 'working' })
      const sendPrompt = stopForMainRestart(runtime)
      await runtime.onPtyExit(PTY_ID, -1, 'mailbox-incarnation')
      const resumeClaim = { bind: vi.fn(), settleFailure: vi.fn() }
      vi.spyOn(runtime['paneOwnedResume'], 'resolveStartup').mockResolvedValue({
        command: `claude --resume ${SESSION_ID}`,
        launchAgent: 'claude',
        resumeProviderSession: { key: 'session_id', id: SESSION_ID },
        resumeClaim
      })
      Object.assign(runtime, {
        createRuntimeOwnedMobileSessionTerminal: async (
          _worktreeId: string,
          _targetsHost: boolean,
          _surface: unknown,
          opts: { onPtyCreated?: (ptyId: string, result: object) => void }
        ) => {
          await replacePaneWithNewProcess(runtime, 'pty-restarted', 'incarnation-restarted')
          opts.onPtyCreated?.('pty-restarted', {})
          return { tab: { ptyId: 'pty-restarted' } }
        }
      })

      await runtime['materializePendingMobileSessionTerminal'](
        WORKTREE_ID,
        {
          type: 'terminal',
          id: 'tab',
          title: 'Claude',
          parentTabId: TAB_ID,
          leafId: LEAF_ID,
          isActive: false
        },
        {}
      )
      expect(resumeClaim.bind).toHaveBeenCalledWith('pty-restarted')
      expect(db.getDispatchContextById(dispatchId)?.status).toBe('dispatched')
      reportResumedAgent(runtime)
      await expectContinuedInNewProcess(db, dispatchId, sendPrompt)
    } finally {
      db.close()
    }
  })

  it("keeps a working worker across main's restartPane when the old agent had reported its conversation", async () => {
    const db = new OrchestrationDb(':memory:')
    try {
      const { runtime } = await createRuntime(db, { launchAgent: 'claude' })
      const dispatchId = seedReadyWorker(db, { presence: 'working' })
      // The old agent's hook rows still name the conversation when the hold begins and when the replacement registers.
      vi.spyOn(runtime.restartResume['deps'], 'paneSessions').mockReturnValue([SESSION_ID])
      const sendPrompt = stopForMainRestart(runtime)
      expect(runtime.restartResume.isHeld(dispatchId)).toBe(true)
      expect(db.getDispatchContextById(dispatchId)?.process_incarnation).toBe(
        `${PTY_ID}:mailbox-incarnation`
      )
      await runtime.onPtyExit(PTY_ID, -1, 'mailbox-incarnation')
      expect(db.getDispatchContextById(dispatchId)?.status).toBe('dispatched')

      await replacePaneWithNewProcess(runtime, 'pty-restarted', 'incarnation-restarted')
      await expectContinuedInNewProcess(db, dispatchId, sendPrompt)
      reportResumedAgent(runtime)
      expect(sendPrompt).toHaveBeenCalledTimes(1)
    } finally {
      db.close()
    }
  })

  it('keeps a working worker restarted again before its resumed agent reported', async () => {
    const db = new OrchestrationDb(':memory:')
    try {
      const { runtime } = await createRuntime(db, { launchAgent: 'claude' })
      const dispatchId = seedReadyWorker(db, { presence: 'working' })
      const sendPrompt = stopForMainRestart(runtime)
      await replacePaneWithNewProcess(runtime, 'pty-first-restart', 'incarnation-first')
      expect(mainRestartRun(runtime)?.stopBeforeWrite?.(['pty-first-restart'])).toBe(true)
      await runtime.onPtyExit(PTY_ID, -1, 'mailbox-incarnation')
      await runtime.onPtyExit('pty-first-restart', -1, 'incarnation-first')
      expect(db.getDispatchContextById(dispatchId)?.status).toBe('dispatched')

      await replacePaneWithNewProcess(runtime, 'pty-restarted', 'incarnation-restarted')
      reportResumedAgent(runtime)
      await expectContinuedInNewProcess(db, dispatchId, sendPrompt)
      expect(sendPrompt).toHaveBeenCalledTimes(1)
    } finally {
      db.close()
    }
  })

  it.each([
    { start: 'refuses before its terminal starts', refused: true },
    { start: 'finds the pane gone', refused: false }
  ])(
    "reports the worker lost at once when main's start after restartPane $start",
    async ({ refused }) => {
      const db = new OrchestrationDb(':memory:')
      try {
        const { runtime } = await createRuntime(db, { launchAgent: 'claude' })
        const dispatchId = seedReadyWorker(db, { presence: 'working' })
        stopForMainRestart(runtime)
        await runtime.onPtyExit(PTY_ID, -1, 'mailbox-incarnation')
        if (refused) {
          runtime.startRestoredPane = async () => {
            throw new Error('tab_not_found')
          }
        } else {
          Object.assign(runtime, { storedPaneBinding: () => null })
        }
        await runtime['startLayoutCommandPane'](
          { type: 'restartPane', workspace: WORKTREE_ID, tabId: TAB_ID, paneKey: PANE_KEY },
          { worktreeId: WORKTREE_ID, tabId: TAB_ID, leafId: LEAF_ID }
        ).catch(() => null)
        expect(db.getDispatchContextById(dispatchId)?.status).toBe('failed')
      } finally {
        db.close()
      }
    }
  )

  it("reports the worker lost at once when main's start after restartPane fails", async () => {
    const db = new OrchestrationDb(':memory:')
    try {
      const { runtime } = await createRuntime(db, { launchAgent: 'claude' })
      const dispatchId = seedReadyWorker(db, { presence: 'working' })
      stopForMainRestart(runtime)
      await runtime.onPtyExit(PTY_ID, -1, 'mailbox-incarnation')
      expect(db.getDispatchContextById(dispatchId)?.status).toBe('dispatched')
      const create = vi.fn(async () => {
        throw new Error('spawn_failed')
      })
      Object.assign(runtime, { createRuntimeOwnedMobileSessionTerminal: create })

      await runtime['startLayoutCommandPane'](
        { type: 'restartPane', workspace: WORKTREE_ID, tabId: TAB_ID, paneKey: PANE_KEY },
        { worktreeId: WORKTREE_ID, tabId: TAB_ID, leafId: LEAF_ID }
      ).catch(() => null)
      expect(create).toHaveBeenCalled()
      expect(db.getDispatchContextById(dispatchId)?.status).toBe('failed')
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

  it('refuses a worker assigned by a paired host before stopping', async () => {
    const db = new OrchestrationDb(':memory:')
    try {
      const { runtime } = await createRuntime(db, { launchAgent: 'claude' })
      db.createRemoteDispatchAttachment({
        runId: 'run-home',
        dispatchId: 'ctx_paired',
        taskId: 'task_paired',
        homePeerFingerprint: 'home',
        protocolVersion: 3,
        runtimeEpoch: 'e',
        mutationReceipt: {
          callerFingerprint: 'home',
          requestId: 'r',
          method: 'orchestration.federationAttachStart',
          payloadHash: 'h'
        }
      })
      db.prepareRemoteAttachmentAuthority({
        dispatchId: 'ctx_paired',
        paneKey: PANE_KEY,
        processIncarnation: `${PTY_ID}:mailbox-incarnation`,
        worktreeId: WORKTREE_ID,
        terminalHandle: TERMINAL_HANDLE,
        setupState: 'ready',
        effects: []
      })
      db.recordRemoteAttachmentStage({
        dispatchId: 'ctx_paired',
        stage: 'input_accepted',
        state: 'ready'
      })
      const worker = runtime.capturePaneRestartWorker({
        agent: 'claude',
        pty: runtime['ptysById'].get(PTY_ID)!,
        paneKey: PANE_KEY,
        session: { key: 'session_id', id: SESSION_ID }
      })
      expect([worker.eligible(), worker.acquire()]).toEqual([false, false])
    } finally {
      db.close()
    }
  })

  it.each(restartCases)('quota restart %s → %s %s', async (...[scenario, expected, timing]) => {
    const db = new OrchestrationDb(':memory:')
    try {
      vi.useFakeTimers({ now: NOW })
      const agent =
        scenario.startsWith('codex') || scenario === 'deadline after stop' ? 'codex' : 'claude'
      const { runtime } = await createRuntime(db, { launchAgent: agent })
      let account = 'a'
      const pastDeadline = Promise.withResolvers<void>()
      if (agent === 'codex') {
        runtime['ptyController']!.prepareCodexAccountRestart = async ({ beforeStop, stop }) => {
          beforeStop?.()
          await stop()
          if (scenario === 'deadline after stop') {
            await pastDeadline.promise
          }
          return { release: () => {} }
        }
      }
      const dispatchId =
        expected === 'ordinary' ? '' : seedReadyWorker(db, { agent, presence: 'working' })
      if (scenario === 'moved tab') {
        db.db
          .prepare('UPDATE dispatch_contexts SET assignee_pane_key = ?')
          .run(`old-tab:${LEAF_ID}`)
      }
      if (scenario === 'missing session') {
        db.db.prepare('UPDATE worker_terminal_resources SET resume_session = NULL').run()
      }
      if (scenario === 'deadline before stop') {
        const resume = runtime.restartResume
        const hold = resume.holdAcrossPaneRestart.bind(resume)
        vi.spyOn(resume, 'holdAcrossPaneRestart').mockImplementation((...args) => {
          const rollback = hold(...args)
          vi.setSystemTime(NOW + 91_000)
          return rollback
        })
      }
      const prompts: string[] = []
      const deps = runtime.restartResume['deps']
      vi.spyOn(deps, 'waitForAgentReady').mockResolvedValue(true)
      vi.spyOn(deps, 'sendPrompt').mockImplementation(async (_, prompt) => {
        prompts.push(prompt)
        return true
      })
      const { mover, openAt } = restartMover(runtime, scenario, db, temporaryDirectories)
      const exits: string[] = []
      let heldBeforeExit = false
      runtime['ptyController']!.stopAndWait = async (id) => {
        heldBeforeExit = runtime.restartResume.isHeld(dispatchId)
        exits.push(id)
        if (scenario === 'failed stop after exit') {
          runtime.observeWorkerAgentExit(PANE_KEY)
          return false
        }
        if (scenario === 'deadline during stop') {
          await pastDeadline.promise
        }
        openAt('opens during stop')
        await runtime.onPtyExit(id, 0, 'mailbox-incarnation', { hostExitConfirmed: true })
        openAt('opens after stop')
        return true
      }
      const typeBeforeRetry = scenario === 'codex input before retry'
      runtime['ptyController']!.write = (id, text) => {
        prompts.push(text)
        if (typeBeforeRetry && text === '\r') {
          // A fresh bracketed paste marker makes the retry recheck the foreground.
          runtime.onPtyData(id, '\x1b[?2004h', 1)
        }
        return true
      }
      let retrying = false
      const activity = runtime['getAgentPromptActivity'].bind(runtime)
      vi.spyOn(runtime['providerSessionHolders'], 'isLiveInAnotherPane').mockResolvedValue(false)
      Object.assign(runtime, {
        waitForFreshWorkerComposer: async () => ({ satisfied: true, status: 'ready' }),
        readLaunchedAgentForeground: async () => {
          retrying = prompts.includes('\r')
          return 'agent'
        },
        getAgentPromptActivity: (handle: string, id: string) => {
          // Input lands during the final activity read, after the retry's foreground check.
          if (retrying && typeBeforeRetry) {
            runtime.terminalRunFacts.recordInput(id, 'driving', 'my draft')
            retrying = false
          }
          return activity(handle, id)
        },
        launchedAgentHostProvesAgent: () => true,
        resolveTerminalWorkspaceLaunchScope: async () => ({}),
        resolveMobileSessionResumeCommand: async () => ({
          command: `${agent} --resume ${SESSION_ID}`
        }),
        captureAgentRestartHistorySeed: async () => {
          if (scenario === 'stop') {
            db.beginWorkerStop(dispatchId, runtime.getRuntimeId())
          }
          if (scenario === 'reassignment') {
            db.completeDispatch(dispatchId)
            seedReadyWorker(db)
          }
          return { busy: false }
        },
        createRuntimeOwnedMobileSessionTerminal: async (
          _home: string,
          _active: boolean,
          _surface: unknown,
          opts: OwnedMobileTerminalCreateOptions
        ) => {
          openAt('opens at spawn')
          opts.onPtySpawnDispatched?.()
          if (scenario === 'failed create') {
            throw new Error('spawn_failed')
          }
          if (scenario === 'deadline during spawn') {
            await pastDeadline.promise
          }
          if (scenario === 'account changed during spawn') {
            account = 'c'
          }
          await replacePaneWithNewProcess(runtime, 'pty-new', 'inc-new', agent)
          const terminal = {
            handle: runtime.getTerminalHandleForPaneKey(PANE_KEY)!,
            ptyId: 'pty-new',
            incarnationId: 'inc-new',
            worktreeId: WORKTREE_ID,
            title: null
          }
          opts.onPtyCreated?.('pty-new', terminal)
          if (scenario === 'new input') {
            runtime.terminalRunFacts.recordInput('pty-new', 'driving', 'my draft')
          }
          runtime['deliverTerminalStartupFollowup'](
            terminal,
            { startupFollowup: opts.startupFollowup },
            false
          )
          if (scenario === 'reused id') {
            await replacePaneWithNewProcess(runtime, 'pty-new', 'inc-other')
          }
          if (scenario === 'deadline awaiting bind') {
            void pastDeadline.promise.then(() => reportResumedAgent(runtime))
          } else {
            reportResumedAgent(runtime)
          }
          return { tab: { status: 'ready', ptyId: 'pty-new' } }
        }
      })
      const pane = {
        agent,
        pty: runtime['ptysById'].get(PTY_ID)!,
        paneKey: PANE_KEY,
        session: { key: 'session_id', id: SESSION_ID }
      } as const
      const adapter: AutomaticSwitchAdapter = {
        provider: agent,
        label: agent,
        after: () => 0,
        idle: () => true,
        stateKey: () => account,
        terminal: {
          warm: async () => {
            openAt('opens empty')
            openAt('opens assigned')
            if (scenario === 'reassigned while warming') {
              db.completeDispatch(dispatchId)
              seedReadyWorker(db)
            }
            return true
          },
          agents: [agent],
          resumes: true,
          panes: async () => [pane],
          paneForKey: () => pane,
          paneAccount: () => 'a',
          hostAccount: () => account,
          limit: () => ({ resetsAt: NOW + 120_000 })
        },
        switch: async ({ cuts }) => {
          if (scenario === 'settled during switch') {
            db.completeDispatch(dispatchId)
          }
          account = 'b'
          return { ...cuts[0], movedTo: 'B' }
        }
      }
      const opened = limit.holdOpening(runtime, scenario, pane, exits)
      const outcome = observeTerminalLimit(adapter, mover, PANE_KEY, timing, () => {
        if (scenario === 'cold assigned') {
          return openAt('cold assigned')
        }
        db.completeDispatch(dispatchId)
        if (scenario === 'reassigned') {
          seedReadyWorker(db)
        }
      })
      await opened?.()
      await vi.advanceTimersByTimeAsync(91_000)
      pastDeadline.resolve()
      await vi.advanceTimersByTimeAsync(2_000)
      const result = await outcome()
      expectRestartDatabase(runtime, scenario, dispatchId, expected, heldBeforeExit)
      expect(runtime.restartResume.isHeld(dispatchId)).toBe(false)
      expect(account).not.toBe('a')
      if (expected === 'held') {
        expect(prompts).toEqual([])
        expect(result).toEqual({ outcome: 'moved', continued: false })
        expect(db.getDispatchContextById(dispatchId)).toMatchObject({
          status: 'dispatched',
          process_incarnation: 'pty-new:inc-new'
        })
      } else if (expected === 'continued' || expected === 'ordinary') {
        const paste = `\x1b[200~${NATIVE_CHAT_USAGE_LIMIT_CONTINUE_MESSAGE}\x1b[201~`
        if (typeBeforeRetry) {
          expect(runtime.terminalRunFacts.readLastTypedInputAt('pty-new')).not.toBeNull()
        }
        const retry = agent === 'codex' && !typeBeforeRetry
        expect(prompts).toEqual(retry ? [paste, '\r', '\r'] : [paste, '\r'])
        expect(result).toEqual({ outcome: 'moved', continued: true })
      } else if (expected === 'failed') {
        expect(exits).toEqual([PTY_ID])
        expect(db.getDispatchContextById(dispatchId)?.status).toBe('failed')
        expect(prompts).toEqual([])
      } else {
        expect(exits).toEqual([])
        expect(prompts).toEqual([])
        expect(result).toEqual({ outcome: 'unmoved' })
        if (scenario === 'deadline before stop') {
          expect(db.getDispatchContextById(dispatchId)?.status).toBe('dispatched')
        }
        if (scenario === 'stop') {
          await runtime.onPtyExit(PTY_ID, 0, 'mailbox-incarnation', { hostExitConfirmed: true })
          expect(db.getWorkerDispatch(dispatchId)?.state).toBe('stopped')
        }
      }
    } finally {
      db.close()
    }
  })
})
