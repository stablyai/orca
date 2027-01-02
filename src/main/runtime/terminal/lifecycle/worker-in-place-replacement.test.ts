import { SESSION_ID, seedReadyWorker } from './worker-in-place-replacement.test-fixture'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { OrchestrationDb } from '../../orchestration/db/orchestration-db'
import { IN_PLACE_RESTART_RESUME_WAIT_MS } from '../../orchestration/workers/restart-resume/terminal-worker-restart-resume'
import {
  createRuntime,
  LAUNCH_TOKEN,
  LEAF_ID,
  PANE_KEY,
  PTY_ID,
  TAB_ID,
  temporaryDirectories,
  TERMINAL_HANDLE,
  WORKTREE_ID
} from '../../orchestration/mailbox/terminal-pointer/orchestration-mailbox-notification-test-harness'
import { agentHookServer } from '../../../agent-hooks/server/agent-hook-server'
import { buildBody } from '../../../agent-hooks/server/testing/server.test-fixtures'
import type { OrcaRuntimeService } from '../../orca-runtime'
import type { TerminalWorkerTurnStops } from '../../orchestration/workers/turn-stops/terminal-worker-turn-stops'
import type { AgentStatusIpcPayload } from '#shared/agent-status/contracts/agent-status-ipc-payload'
import type { AgentStatusStoreView } from '../../sidebar-inputs/workspace-facts/workspace-activity-facts-producer'
import { registerBoundPty } from '../layout/bind-first-pane.test-fixture'
import { AGENT_SESSION_TERMINAL_RESTART_CONTINUATION_MESSAGE } from '#shared/agent-session/lifecycle/stopping/agent-session-restart-continuation'

vi.mock('electron', () => ({
  app: { getPath: vi.fn(() => tmpdir()), isPackaged: false },
  BrowserWindow: { fromId: vi.fn(() => null) },
  ipcMain: { on: vi.fn(), removeListener: vi.fn() },
  webContents: { fromId: vi.fn(() => null) }
}))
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
  await runtime.parts.graph.syncWindowGraph(1, graph, { includeAgentSenders: false })
}

function reportResumedAgent(runtime: Awaited<ReturnType<typeof createRuntime>>['runtime']): void {
  runtime.restartResume.observePaneAgents([{ paneKey: PANE_KEY, sessionId: SESSION_ID }])
}

/** Main stops the pane's terminal for a window's restartPane (an account switch's Restart); its kill
 *  is not awaited, so the old terminal's exit may come before or after the replacement binds. */
function stopForMainRestart(
  runtime: Awaited<ReturnType<typeof createRuntime>>['runtime']
): ReturnType<typeof vi.fn> {
  vi.mocked(runtime.parts.ptyHost.ptyController!.kill).mockReturnValue(true)
  const deps = runtime.restartResume['deps']
  vi.spyOn(deps, 'waitForAgentReady').mockResolvedValue(true)
  const sendPrompt = vi.fn(async () => true)
  vi.spyOn(deps, 'sendPrompt').mockImplementation(sendPrompt)
  expect(mainRestartRun(runtime)?.stopBeforeWrite?.([PTY_ID])).toBe(true)
  return sendPrompt
}

function mainRestartRun(runtime: Awaited<ReturnType<typeof createRuntime>>['runtime']) {
  return runtime.parts.layout['commandWrites']['runs'].runFor({
    type: 'restartPane',
    workspace: WORKTREE_ID,
    tabId: TAB_ID,
    paneKey: PANE_KEY
  })
}

function takeOverPaneHandle(runtime: OrcaRuntimeService): void {
  runtime.parts.records.registerPreAllocatedHandleForPty('pty-restarted', TERMINAL_HANDLE)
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
      AGENT_SESSION_TERMINAL_RESTART_CONTINUATION_MESSAGE,
      `${dispatchId}:restart-continue`,
      expect.any(Function)
    )
  )
  const dispatch = db.dispatches.getDispatchContextById(dispatchId)
  expect(dispatch?.status).toBe('dispatched')
  expect(dispatch?.process_incarnation).toBe('pty-restarted:incarnation-restarted')
}

function claudeRow(state: 'done' | 'working'): AgentStatusIpcPayload {
  const at = Date.now()
  return {
    paneKey: PANE_KEY,
    worktreeId: WORKTREE_ID,
    connectionId: null,
    launchToken: LAUNCH_TOKEN,
    agentType: 'claude',
    providerSession: { key: 'session_id', id: SESSION_ID },
    state,
    prompt: '',
    receivedAt: at,
    stateStartedAt: at
  }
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
      const initialGeneration =
        db.dispatches.getDispatchContextById(dispatchId)!.consumer_generation

      // First replacement: SessionEnd arrives before PTY exit, then the new process binds.
      const settleFirst = runtime.parts.records.intentionalPtyStops.mark(
        PTY_ID,
        'replaced-resume',
        'mailbox-incarnation'
      )
      runtime.parts.workers.observeWorkerAgentExit(PANE_KEY)
      expect(db.dispatches.getDispatchContextById(dispatchId)?.status).toBe('dispatched')

      await runtime.parts.exits.onPtyExit(PTY_ID, 0, 'mailbox-incarnation', {
        hostExitConfirmed: true
      })
      settleFirst(true)
      expect(db.dispatches.getDispatchContextById(dispatchId)?.status).toBe('dispatched')
      expect(db.workerDispatches.getWorkerDispatch(dispatchId)?.stage).not.toBe('restart_resumed')
      expect(db.workerDispatches.getWorkerDispatch(dispatchId)?.stage).not.toBe('restart_offered')

      await replacePaneWithNewProcess(runtime, 'pty-replacement-1', 'incarnation-1')
      // A late agent-exit hook while still held must not fail the Dispatch.
      runtime.parts.workers.observeWorkerAgentExit(PANE_KEY)
      expect(db.dispatches.getDispatchContextById(dispatchId)?.status).toBe('dispatched')

      reportResumedAgent(runtime)
      await vi.waitFor(() =>
        expect(db.dispatches.getDispatchContextById(dispatchId)?.process_incarnation).toBe(
          'pty-replacement-1:incarnation-1'
        )
      )
      expect(db.dispatches.getDispatchContextById(dispatchId)?.consumer_generation).toBe(
        initialGeneration + 1
      )
      expect(db.workerTerminals.getWorkerTerminalResourceByOwner(dispatchId)?.release_state).toBe(
        'retained'
      )
      expect(
        db.workerTerminals.getWorkerTerminalResourceByOwner(dispatchId)?.process_incarnation
      ).toBe('pty-replacement-1:incarnation-1')

      // Second replacement binds again without being blocked by a restart stage.
      const settleSecond = runtime.parts.records.intentionalPtyStops.mark(
        'pty-replacement-1',
        'replaced-resume',
        'incarnation-1'
      )
      await runtime.parts.exits.onPtyExit('pty-replacement-1', 0, 'incarnation-1', {
        hostExitConfirmed: true
      })
      settleSecond(true)
      expect(db.dispatches.getDispatchContextById(dispatchId)?.status).toBe('dispatched')

      await replacePaneWithNewProcess(runtime, 'pty-replacement-2', 'incarnation-2')
      reportResumedAgent(runtime)
      await vi.waitFor(() =>
        expect(db.dispatches.getDispatchContextById(dispatchId)?.process_incarnation).toBe(
          'pty-replacement-2:incarnation-2'
        )
      )
      expect(db.dispatches.getDispatchContextById(dispatchId)?.consumer_generation).toBe(
        initialGeneration + 2
      )
      expect(db.workerTerminals.getWorkerTerminalResourceByOwner(dispatchId)?.release_state).toBe(
        'retained'
      )
      // In-place replacements must not accumulate in startup-recovery's resumed set.
      expect(runtime.restartResume.isResumingThisStart(dispatchId)).toBe(false)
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
        await runtime.parts.exits.onPtyExit(PTY_ID, -1, 'mailbox-incarnation')
        expect(db.dispatches.getDispatchContextById(dispatchId)?.status).toBe('dispatched')

        reportResumedAgent(runtime)
        await expectContinuedInNewProcess(db, dispatchId, sendPrompt)
        expect(sendPrompt).toHaveBeenCalledTimes(1)
      } finally {
        db.close()
      }
    }
  )

  it.each(['done', 'working'] as const)('keeps the worker assigned while %s', async (state) => {
    const db = new OrchestrationDb(':memory:')
    let turnStops: TerminalWorkerTurnStops | undefined
    try {
      let row = claudeRow(state)
      const mutations: Parameters<AgentStatusStoreView['subscribeStatusRowMutations']>[0][] = []
      const { runtime } = await createRuntime(db, {
        launchAgent: 'claude',
        getPublicAgentStatusSnapshotForPane: () => [row]
      })
      turnStops = runtime.parts.workers.terminalWorkerTurnStops
      runtime.attachAgentStatusStore({
        getStatusSnapshot: () => [row],
        getStatusSnapshotForPane: () => [row],
        subscribeStatusRowMutations: (listener) => {
          mutations.push(listener)
          return () => {}
        },
        subscribeStatusFreshness: () => () => {}
      })
      const dispatchId = seedReadyWorker(db, { alreadyOpen: true })
      const before = row
      row = claudeRow(state === 'working' ? 'done' : 'working')
      mutations.forEach((mutated) => mutated({ before, after: row }))

      const sendPrompt = stopForMainRestart(runtime)
      await runtime.parts.exits.onPtyExit(PTY_ID, 0, 'mailbox-incarnation', {
        hostExitConfirmed: true
      })
      await replacePaneWithNewProcess(runtime, 'pty-restarted', 'incarnation-restarted')
      reportResumedAgent(runtime)
      if (row.state === 'working') {
        await expectContinuedInNewProcess(db, dispatchId, sendPrompt)
      }
      expect(db.dispatches.getDispatchContextById(dispatchId)?.status).toBe('dispatched')
      expect(db.workerTerminals.getWorkerTerminalResourceByOwner(dispatchId)).toMatchObject({
        ownership_state: 'external',
        process_incarnation: 'pty-restarted:incarnation-restarted'
      })
    } finally {
      // The finish it announced waits out a quiet window, then reads the database.
      turnStops?.['news'].dispose()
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
        runtime.parts.records.terminalIdentity.setPtyIncarnationId(
          runtime.parts.records.ptysById.get(PTY_ID)!,
          incarnationId
        )
        takeOverPaneHandle(runtime)
        await runtime.parts.exits.onPtyExit(PTY_ID, 0, incarnationId ?? undefined, {
          hostExitConfirmed: true
        })
        expect(db.dispatches.getDispatchContextById(dispatchId)?.status).toBe('failed')
      } finally {
        db.close()
      }
    }
  )

  it('does not rebind a Dispatch that settled while held for replacement', async () => {
    const db = new OrchestrationDb(':memory:')
    try {
      const { runtime } = await createRuntime(db, { launchAgent: 'claude' })
      const dispatchId = seedReadyWorker(db, { retained: true })
      const settle = runtime.parts.records.intentionalPtyStops.mark(
        PTY_ID,
        'replaced-resume',
        'mailbox-incarnation'
      )
      await runtime.parts.exits.onPtyExit(PTY_ID, 0, 'mailbox-incarnation', {
        hostExitConfirmed: true
      })
      settle(true)

      db.dispatchCompletion.completeDispatch(dispatchId)
      await replacePaneWithNewProcess(runtime, 'pty-replacement-late', 'incarnation-late')
      reportResumedAgent(runtime)
      await new Promise((resolve) => setTimeout(resolve, 0))

      const ctx = db.dispatches.getDispatchContextById(dispatchId)!
      expect(ctx.status).toBe('completed')
      expect(ctx.process_incarnation).toBe(`${PTY_ID}:mailbox-incarnation`)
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
      const settle = runtime.parts.records.intentionalPtyStops.mark(
        PTY_ID,
        'replaced-resume',
        'mailbox-incarnation'
      )
      await runtime.parts.exits.onPtyExit(PTY_ID, 0, 'mailbox-incarnation', {
        hostExitConfirmed: true
      })
      settle(true)
      expect(db.dispatches.getDispatchContextById(dispatchId)?.status).toBe('dispatched')

      await vi.advanceTimersByTimeAsync(IN_PLACE_RESTART_RESUME_WAIT_MS)
      expect(db.dispatches.getDispatchContextById(dispatchId)?.status).toBe('failed')
    } finally {
      db.close()
    }
  })

  it.each([
    { offline: 'its agent exits', hooks: ['prompt', 'exit'], status: 'failed' },
    {
      offline: 'its agent exits and a successor starts in its pane',
      hooks: ['prompt', 'exit', 'successor'],
      status: 'dispatched'
    },
    { offline: 'only a command mark ends', hooks: ['prompt'], status: 'dispatched' }
  ])(
    'leaves a worker $status after a restart when $offline while Orca is down',
    async ({ hooks, status }) => {
      const db = new OrchestrationDb(':memory:')
      const userDataPath = mkdtempSync(join(tmpdir(), 'orca-unheard-exit-'))
      temporaryDirectories.push(userDataPath)
      const prompt = { hook_event_name: 'UserPromptSubmit', session_id: SESSION_ID, prompt: 'task' }
      const payloads: Record<string, Record<string, unknown>> = {
        prompt,
        exit: { ...prompt, hook_event_name: 'SessionEnd', reason: 'prompt_input_exit' },
        successor: { ...prompt, session_id: 'successor-session' }
      }
      const records = hooks.map((hook) => ({
        ...buildBody(payloads[hook], { paneKey: PANE_KEY, tabId: TAB_ID }),
        // Another platform's process is never probed, so only the hooks decide.
        agentProcess: hooks.includes('exit')
          ? {
              pid: hook === 'successor' ? 4002 : 4001,
              platform: process.platform === 'linux' ? 'darwin' : 'linux',
              startTime: 'b'
            }
          : undefined,
        source: 'claude',
        receivedAt: Date.now() - 60_000
      }))
      const spool = join(userDataPath, 'agent-hooks', 'spool')
      mkdirSync(spool, { recursive: true })
      writeFileSync(
        join(spool, 'pane.jsonl'),
        records.map((record) => `${JSON.stringify(record)}\n`).join('')
      )
      try {
        const { runtime } = await createRuntime(db, { launchAgent: 'claude' })
        const dispatchId = seedReadyWorker(db, { presence: 'working' })
        await agentHookServer.start({ env: 'production', userDataPath })
        if (!hooks.includes('exit')) {
          agentHookServer.retireProcessAuthority(PANE_KEY, { confirmedExit: true })
        }
        expect(await agentHookServer.checkAgentPresenceSince(PANE_KEY, 0)).toBe('exited')

        await runtime.parts.recovery.continueAfterStartupRestoration(Promise.resolve())
        await runtime.parts.recovery.reportWorkerStopsAcrossRestartOnce()
        expect(db.dispatches.getDispatchContextById(dispatchId)?.status).toBe(status)
      } finally {
        agentHookServer.stop()
        agentHookServer.clearPaneState(PANE_KEY, { forgetAgentExit: true })
        db.close()
      }
    }
  )

  it('refuses a worker assigned by a paired host before stopping', async () => {
    const db = new OrchestrationDb(':memory:')
    try {
      const { runtime } = await createRuntime(db, { launchAgent: 'claude' })
      db.remoteAttachments.createRemoteDispatchAttachment({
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
      db.remoteAuthority.prepareRemoteAttachmentAuthority({
        dispatchId: 'ctx_paired',
        paneKey: PANE_KEY,
        processIncarnation: `${PTY_ID}:mailbox-incarnation`,
        worktreeId: WORKTREE_ID,
        terminalHandle: TERMINAL_HANDLE,
        setupState: 'ready',
        effects: []
      })
      db.remoteAttachments.recordRemoteAttachmentStage({
        dispatchId: 'ctx_paired',
        stage: 'input_accepted',
        state: 'ready'
      })
      const worker = runtime.parts.recovery.capturePaneRestartWorker({
        agent: 'claude',
        pty: runtime.parts.records.ptysById.get(PTY_ID)!,
        paneKey: PANE_KEY,
        session: { key: 'session_id', id: SESSION_ID }
      })
      expect([worker.eligible(), worker.acquire()]).toEqual([false, false])
    } finally {
      db.close()
    }
  })
})
