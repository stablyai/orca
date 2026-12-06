import { readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AgentStatusIpcPayload } from '../../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import { WRITE_ACCEPTED } from '../../../../../shared/terminal/pty/lifecycle/pty-write-settlement'
import { eraseRpcMethods, isStreamingMethod } from '../../../rpc/core'
import { ORCHESTRATION_SEND_METHODS } from '../../../rpc/methods/orchestration/messaging/send-methods'
import { createRootDispatch } from '../../db/root-dispatch-test-fixture'
import {
  createDatabase,
  createRuntime,
  PANE_KEY,
  PTY_ID,
  temporaryDirectories,
  TERMINAL_HANDLE
} from './orchestration-mailbox-notification-test-harness'

// Windows can't prove the agent itself is in front, so it never presses Stop.
const posix = describe.skipIf(process.platform === 'win32')

vi.mock('electron', () => ({
  app: { getPath: vi.fn(() => '/tmp'), isPackaged: false },
  BrowserWindow: { fromId: vi.fn(() => null) },
  ipcMain: { on: vi.fn(), removeListener: vi.fn() },
  webContents: { fromId: vi.fn(() => null) }
}))

const ESC = '\x1b'
const COORDINATOR = 'term_coord'
const COORDINATOR_PANE = 'tab_coord:aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const FIXTURES = join(__dirname, '../../../__fixtures__')
const methods = eraseRpcMethods([...ORCHESTRATION_SEND_METHODS])

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  for (const directory of temporaryDirectories.splice(0)) {
    rmSync(directory, { recursive: true, force: true })
  }
})

function workingHookRow(): AgentStatusIpcPayload {
  return {
    paneKey: PANE_KEY,
    terminalHandle: TERMINAL_HANDLE,
    connectionId: null,
    agentType: 'antigravity',
    state: 'working',
    prompt: '',
    receivedAt: Date.now(),
    stateStartedAt: Date.now()
  }
}

/** An Antigravity worker mid-turn on a Dispatch; returns the bytes Orca typed after `send --interrupt`. */
async function interruptAgy(screen: string, hookReports: boolean) {
  vi.useFakeTimers()
  const hookRows: AgentStatusIpcPayload[] = []
  const db = createDatabase('orca-agy-turn-stop-')
  const { runtime } = await createRuntime(db, {
    launchAgent: 'antigravity',
    getPublicAgentStatusSnapshotForPane: () => hookRows
  })
  const typed: string[] = []
  const foreground = 'agy'
  runtime.setPtyController({
    getSize: () => ({ cols: 120, rows: 40 }),
    write: (_ptyId, data) => typed.push(data) > 0,
    writeWithSettlement: async (_ptyId, data) => {
      typed.push(data)
      return WRITE_ACCEPTED
    },
    kill: vi.fn(),
    getForegroundProcess: async () => foreground,
    supportsForegroundObservation: () => true,
    listProcesses: vi.fn(async () => []),
    inspectProcess: async (ptyId) => ({
      foregroundProcess: foreground,
      hasChildProcesses: true,
      foregroundObservation: {
        ptyId,
        ptyIncarnationId: 'mailbox-incarnation',
        authorityGeneration: 'test',
        observationEpoch: 1,
        capturedAgeMs: 0,
        verdict: 'observed',
        source: 'pty-master',
        foregroundKind: 'non-shell',
        processName: foreground
      }
    })
  })
  const paneKeyOf = runtime.getTerminalPaneKey.bind(runtime)
  vi.spyOn(runtime, 'getTerminalPaneKey').mockImplementation((handle) =>
    handle === COORDINATOR ? COORDINATOR_PANE : paneKeyOf(handle)
  )
  await runtime.listTerminals()
  runtime.onPtyData(PTY_ID, '\x1b]7501;state=working:app=antigravity\x07', 1)
  await runtime.serializeMainTerminalBuffer(PTY_ID)
  const run = db.createRun({
    objective: 'Interrupt an agy worker',
    coordinatorHandle: COORDINATOR,
    coordinatorPaneKey: COORDINATOR_PANE
  })
  const task = db.createTask({ spec: 'long tool call', runId: run.id })
  const dispatch = createRootDispatch(
    db,
    task.id,
    TERMINAL_HANDLE,
    PANE_KEY,
    undefined,
    runtime.getTerminalProcessIncarnation(TERMINAL_HANDLE) ?? undefined
  )
  try {
    await vi.advanceTimersByTimeAsync(1_000)
    if (hookReports) {
      hookRows.push(workingHookRow())
    }
    runtime.onPtyData(PTY_ID, screen, 2)
    await runtime.serializeMainTerminalBuffer(PTY_ID)
    await vi.advanceTimersByTimeAsync(4_000)
    const method = methods.find((candidate) => candidate.name === 'orchestration.send')
    if (!method || isStreamingMethod(method)) {
      throw new Error('No send method')
    }
    const params = {
      from: COORDINATOR,
      to: `dispatch:${dispatch.id}`,
      subject: 'Pivot',
      body: 'New plan.',
      interrupt: true
    }
    const receipt = await method.handler(method.params?.parse(params), { runtime })
    await vi.advanceTimersByTimeAsync(3_000)
    return { receipt, typed }
  } finally {
    db.close()
  }
}

const fixture = (name: string) => readFileSync(join(FIXTURES, name), 'utf8')
const questionMenu = `\x1b[H\x1b[2J\x1b[20;1HWhich database should we use?\r\n> 1. Yes, proceed\r\n  2. No, cancel\r\n  ↑/↓ Navigate\r\nesc to cancel`

posix('send --interrupt to an Antigravity terminal worker', () => {
  it('presses Esc once mid-turn when its hook reports the turn', async () => {
    const { receipt, typed } = await interruptAgy(fixture('antigravity-busy-mid-turn.txt'), true)
    expect(receipt).toMatchObject({ interrupt: 'stop requested' })
    expect(typed.filter((data) => data === ESC)).toHaveLength(1)
  })

  it('presses no Esc without a hook row, where it could cancel a question menu', async () => {
    const { receipt, typed } = await interruptAgy(questionMenu, false)
    expect(receipt).toMatchObject({
      interrupt: 'not available for this agent (delivered as normal mail)'
    })
    expect(typed).not.toContain(ESC)
  })
})
