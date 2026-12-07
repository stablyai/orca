import { rmSync } from 'node:fs'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { WRITE_ACCEPTED } from '../../../../../shared/terminal/pty/lifecycle/pty-write-settlement'
import { eraseRpcMethods, isStreamingMethod } from '../../../rpc/core'
import { ORCHESTRATION_SEND_METHODS } from '../../../rpc/methods/orchestration/messaging/send-methods'
import type { AgentStatusIpcPayload } from '../../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import { createRootDispatch } from '../../db/root-dispatch-test-fixture'
import {
  createDatabase,
  createRuntime,
  isMailboxPointer,
  PANE_KEY,
  PTY_ID,
  temporaryDirectories,
  TERMINAL_HANDLE,
  WORKTREE_ID
} from './orchestration-mailbox-notification-test-harness'

const posix = describe.skipIf(process.platform === 'win32')
const ESC = '\x1b'
const COORDINATOR = 'term_coord'
const COORDINATOR_PANE = 'tab_coord:aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const INCARNATION = 'mailbox-incarnation'

type Runtime = Awaited<ReturnType<typeof createRuntime>>['runtime']

const methods = eraseRpcMethods([...ORCHESTRATION_SEND_METHODS])
function call(name: string, params: Record<string, unknown>, runtime: Runtime): Promise<unknown> {
  const method = methods.find((candidate) => candidate.name === name)
  if (!method || isStreamingMethod(method)) {
    throw new Error(`No method ${name}`)
  }
  return Promise.resolve(
    method.handler(method.params ? method.params.parse(params) : undefined, { runtime })
  )
}

function setForegroundAgent(runtime: Runtime, ptyId: string, agent: string | null): void {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: drives the runtime's own foregroundAgent field in test setup.
  const ptys = (runtime as unknown as { ptysById: Map<string, { foregroundAgent: string | null }> })
    .ptysById
  ptys.get(ptyId)!.foregroundAgent = agent
}

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  for (const directory of temporaryDirectories.splice(0)) {
    rmSync(directory, { recursive: true, force: true })
  }
})

async function setUpExternalTerminal(options: {
  workingTitle: string
  foregroundProcess: string
  confirmForegroundProcess?: string | null
  foregroundKind?: 'non-shell' | 'shell'
  observedProcessName?: string
  hookRows?: AgentStatusIpcPayload[]
  workerAgent?: string
  screenOutput?: string
}) {
  vi.useFakeTimers()
  const db = createDatabase('orca-turn-stop-external-')
  const { runtime } = await createRuntime(db, {
    launchAgent: null,
    getPublicAgentStatusSnapshotForPane: () => options.hookRows ?? []
  })
  const writes: { ptyId: string; data: string }[] = []
  runtime.setPtyController({
    write: (ptyId, data) => {
      writes.push({ ptyId, data })
      return true
    },
    writeWithSettlement: async (ptyId, data) => {
      writes.push({ ptyId, data })
      return WRITE_ACCEPTED
    },
    kill: vi.fn(),
    getForegroundProcess: async () => options.foregroundProcess,
    confirmForegroundProcess:
      options.confirmForegroundProcess !== undefined
        ? async () => options.confirmForegroundProcess ?? null
        : undefined,
    supportsForegroundObservation: () => true,
    listProcesses: vi.fn(async () => []),
    inspectProcess: async (ptyId) => ({
      foregroundProcess: options.observedProcessName ?? options.foregroundProcess,
      hasChildProcesses: true,
      foregroundObservation: {
        ptyId,
        ptyIncarnationId: INCARNATION,
        authorityGeneration: 'test',
        observationEpoch: 1,
        capturedAgeMs: 0,
        verdict: 'observed',
        source: 'pty-master',
        foregroundKind: options.foregroundKind ?? 'non-shell',
        processName: options.observedProcessName ?? options.foregroundProcess
      }
    })
  })
  const paneKeyOf = runtime.getTerminalPaneKey.bind(runtime)
  vi.spyOn(runtime, 'getTerminalPaneKey').mockImplementation((handle) =>
    handle === COORDINATOR ? COORDINATOR_PANE : paneKeyOf(handle)
  )
  await runtime.listTerminals()
  const setTitle = async (text: string) => {
    runtime.onPtyData(PTY_ID, `\x1b]0;${text}\x07`, 1)
    await runtime.serializeMainTerminalBuffer(PTY_ID)
  }
  await setTitle(options.workingTitle)
  if (options.screenOutput) {
    runtime.onPtyData(PTY_ID, options.screenOutput, 1)
    await runtime.serializeMainTerminalBuffer(PTY_ID)
  }
  // Keep foregroundAgent null as on an existing terminal before/without cached foreground recognition.
  setForegroundAgent(runtime, PTY_ID, null)

  const run = db.createRun({
    objective: 'Interrupt an external terminal worker',
    coordinatorHandle: COORDINATOR,
    coordinatorPaneKey: COORDINATOR_PANE
  })
  const task = db.createTask({ spec: 'Run python3 sleep', runId: run.id })
  const processIncarnation = runtime.getTerminalProcessIncarnation(TERMINAL_HANDLE) ?? undefined
  let dispatchId: string
  if (options.workerAgent) {
    const started = db.createStartingWorkerDispatch({
      creator: { kind: 'terminal', handle: COORDINATOR, paneKey: COORDINATOR_PANE },
      maxDepth: 2,
      taskId: task.id,
      taskSpec: task.spec,
      taskRunId: run.id,
      startOptions: {
        terminal: TERMINAL_HANDLE,
        agent: options.workerAgent,
        launch: { effective: { agent: options.workerAgent } }
      }
    })
    db.prepareStartingWorkerAuthority({
      dispatchId: started.dispatch.id,
      handle: TERMINAL_HANDLE,
      paneKey: PANE_KEY,
      processIncarnation: processIncarnation ?? null,
      worktreeId: WORKTREE_ID,
      effects: [{ kind: 'terminal', role: 'agent', action: 'reused', id: TERMINAL_HANDLE }],
      setupState: 'not_applicable',
      terminalOwnership: 'external'
    })
    db.markWorkerDispatchReady(started.dispatch.id)
    dispatchId = started.dispatch.id
  } else {
    dispatchId = createRootDispatch(
      db,
      task.id,
      TERMINAL_HANDLE,
      PANE_KEY,
      undefined,
      processIncarnation
    ).id
  }
  const send = (interrupt: boolean, subject = 'Interrupt') =>
    call(
      'orchestration.send',
      { from: COORDINATOR, to: `dispatch:${dispatchId}`, subject, body: 'Stop now', interrupt },
      runtime
    )
  const typed = () => writes.filter((write) => write.ptyId === PTY_ID).map((write) => write.data)
  return { db, runtime, send, typed, setTitle }
}

posix('send --interrupt to a worker in an existing (external) terminal', () => {
  it('stops a busy Claude worker in an existing terminal with native version p_comm and title evidence', async () => {
    const { db, send, typed, setTitle } = await setUpExternalTerminal({
      workingTitle: '⠋ Claude Code',
      foregroundProcess: '2.1.337',
      observedProcessName: '2.1.337',
      confirmForegroundProcess: 'claude'
    })
    try {
      const receipt = await send(true)
      expect(receipt).toMatchObject({ interrupt: 'stop requested' })
      await vi.advanceTimersByTimeAsync(2_000)
      expect(typed()).toEqual([ESC])

      await setTitle('✳ Claude Code')
      await vi.advanceTimersByTimeAsync(1_000)
      expect(typed().filter((data) => data === ESC)).toHaveLength(1)
      expect(typed().filter(isMailboxPointer)).toHaveLength(1)
    } finally {
      db.close()
    }
  })

  it('stops a busy Claude worker in an existing terminal with generic spinner title via external worker dispatch agent', async () => {
    const { db, send, typed, setTitle } = await setUpExternalTerminal({
      workingTitle: '⠋ Run python3',
      foregroundProcess: '2.1.337',
      observedProcessName: 'claude',
      workerAgent: 'claude'
    })
    try {
      const receipt = await send(true)
      expect(receipt).toMatchObject({ interrupt: 'stop requested' })
      await vi.advanceTimersByTimeAsync(2_000)
      expect(typed()).toEqual([ESC])

      await setTitle('✳ Claude Code')
      await vi.advanceTimersByTimeAsync(1_000)
      expect(typed().filter((data) => data === ESC)).toHaveLength(1)
      expect(typed().filter(isMailboxPointer)).toHaveLength(1)
    } finally {
      db.close()
    }
  })

  it.each([
    { label: 'plain shell', foregroundKind: 'shell' as const, processName: 'zsh' },
    { label: 'non-agent process', foregroundKind: 'non-shell' as const, processName: 'python3' }
  ])(
    'never presses Stop when a $label is in front of an existing terminal',
    async ({ foregroundKind, processName }) => {
      const { db, send, typed } = await setUpExternalTerminal({
        workingTitle: '⠋ Claude Code',
        foregroundProcess: processName,
        observedProcessName: processName,
        confirmForegroundProcess: processName,
        foregroundKind,
        workerAgent: 'claude'
      })
      try {
        const receipt = await send(true)
        expect(receipt).toMatchObject({ interrupt: 'stop requested' })
        await vi.advanceTimersByTimeAsync(3_000)
        expect(typed().filter((data) => data === ESC)).toHaveLength(0)
      } finally {
        db.close()
      }
    }
  )

  it('returns interrupt unavailable for an existing terminal running an agent without a Stop key', async () => {
    const { db, send, typed } = await setUpExternalTerminal({
      workingTitle: '⠋ OpenCode',
      foregroundProcess: 'opencode',
      observedProcessName: 'opencode',
      workerAgent: 'opencode'
    })
    try {
      await expect(send(true)).resolves.toMatchObject({
        interrupt: 'not available for this agent (delivered as normal mail)'
      })
      await vi.advanceTimersByTimeAsync(3_000)
      expect(typed().filter((data) => data === ESC)).toHaveLength(0)
    } finally {
      db.close()
    }
  })

  it('refuses Stop when a Claude dialog is visible on screen', async () => {
    const { db, send, typed } = await setUpExternalTerminal({
      workingTitle: '⠋ Claude Code',
      foregroundProcess: '2.1.337',
      observedProcessName: 'claude',
      workerAgent: 'claude',
      screenOutput: 'Do you want to proceed?\r\nEnter to select · Esc to cancel\r\n'
    })
    try {
      await expect(send(true)).resolves.toMatchObject({
        interrupt: 'not available for this agent (delivered as normal mail)'
      })
      await vi.advanceTimersByTimeAsync(3_000)
      expect(typed().filter((data) => data === ESC)).toHaveLength(0)
    } finally {
      db.close()
    }
  })

  it('releases the lease without pressing Stop when the pane agent changes during the foreground read', async () => {
    const rig = await setUpExternalTerminal({
      workingTitle: '⠋ Claude Code',
      foregroundProcess: '2.1.337',
      observedProcessName: 'claude',
      workerAgent: 'claude'
    })
    let finishRead = () => {}
    const read = rig.runtime.readLaunchedAgentForeground.bind(rig.runtime)
    vi.spyOn(rig.runtime, 'readLaunchedAgentForeground').mockImplementationOnce(
      (...args) =>
        new Promise((resolve) => {
          finishRead = () => resolve(read(...args))
        })
    )
    try {
      await expect(rig.send(true)).resolves.toMatchObject({ interrupt: 'stop requested' })
      await vi.advanceTimersByTimeAsync(100)
      // Simulate the pane's foreground agent resolving to a different agent mid-read.
      setForegroundAgent(rig.runtime, PTY_ID, 'codex')
      finishRead()
      await vi.advanceTimersByTimeAsync(3_000)
      expect(rig.typed().filter((data) => data === ESC)).toHaveLength(0)
    } finally {
      rig.db.close()
    }
  })

  it('ignores an older hook row from a prior agent so it does not mask the live Claude turn', async () => {
    const hookRows: AgentStatusIpcPayload[] = []
    const { db, send, typed } = await setUpExternalTerminal({
      workingTitle: '⠋ Claude Code',
      foregroundProcess: '2.1.337',
      observedProcessName: 'claude',
      hookRows,
      workerAgent: 'claude'
    })
    // Hook row predates the current working turn's start.
    hookRows.push({
      paneKey: PANE_KEY,
      terminalHandle: TERMINAL_HANDLE,
      connectionId: null,
      agentType: 'opencode',
      state: 'done',
      prompt: '',
      receivedAt: Date.now() - 5_000,
      stateStartedAt: Date.now() - 5_000
    })
    try {
      const receipt = await send(true)
      expect(receipt).toMatchObject({ interrupt: 'stop requested' })
      await vi.advanceTimersByTimeAsync(2_000)
      expect(typed()).toEqual([ESC])
    } finally {
      db.close()
    }
  })
})
