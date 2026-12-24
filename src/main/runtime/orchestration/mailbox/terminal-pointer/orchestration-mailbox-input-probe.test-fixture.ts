import { tmpdir } from 'node:os'
import { vi } from 'vitest'
import type { AgentStatusIpcPayload } from '../../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import {
  createRuntime,
  PANE_KEY,
  PTY_ID,
  TERMINAL_HANDLE
} from './orchestration-mailbox-notification-test-harness'
import { OrchestrationDb } from '../../db/orchestration-db'

vi.mock('electron', () => ({
  app: { getPath: vi.fn(() => tmpdir()), isPackaged: false },
  BrowserWindow: { fromId: vi.fn(() => null) },
  ipcMain: { on: vi.fn(), removeListener: vi.fn() },
  webContents: { fromId: vi.fn(() => null) }
}))

export const CLAUDE_COMPOSER = '\x1b[?2031h\x1b[?2004h│ ❯  │\x1b[?25h'

export function doneRow(): AgentStatusIpcPayload {
  const now = Date.now()
  return {
    paneKey: PANE_KEY,
    terminalHandle: TERMINAL_HANDLE,
    agentType: 'claude',
    state: 'done',
    prompt: '',
    connectionId: null,
    receivedAt: now,
    stateStartedAt: now,
    mainAgent: { state: 'done', stateStartedAt: now }
  }
}

export type ProbeInternals = {
  ptysById: Map<
    string,
    {
      lastAgentStatus: string | null
      lastAgentStatusObservedLive: boolean
      lastAgentStatusWorkingStartedAtEpochMs?: number
      permissionWaitHookedAfterEpochMs?: number
      lastAgentStatusObservationSequence?: number | null
      incarnationId?: string | null
      launchAgent?: string | null
    }
  >
  agentPromptExplicitStatusFloorByPtyId: Map<string, number>
  agentPromptLifecycleByPtyId: Map<string, { status: string | null; workingSequence: number }>
  getLeavesForPty: (ptyId: string) => {
    leafId: string
    lastAgentStatus: string | null
    lastAgentStatusObservedLive: boolean
  }[]
  terminalRunFacts: { lastTypedInputAtByPtyId: Map<string, number> }
  leavesByPtyId: Map<
    string,
    {
      leafId: string
      lastAgentStatus: string | null
      lastAgentStatusObservedLive: boolean
    }[]
  >
  mailForegroundShellProbe: (ptyId: string) => {
    incarnationId: string
    read: () => Promise<boolean>
  } | null
}

/** Test-only view of the runtime's private delivery state. */
export function probeInternals(runtime: object): ProbeInternals {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test-only view of PTY records and probe hooks.
  return runtime as ProbeInternals
}

/** A live Claude pane whose title left a non-input status, at an idle composer. */
export async function livePaneWithStaleStatus(rows: () => AgentStatusIpcPayload[]) {
  vi.useFakeTimers()
  const db = new OrchestrationDb(':memory:')
  const reads = vi.fn(rows)
  const harness = await createRuntime(db, {
    launchAgent: 'claude',
    foregroundProcess: 'claude',
    getAgentStatusSnapshotForPane: reads
  })
  const { runtime, write } = harness
  await runtime.listTerminals()
  runtime.onPtyData(PTY_ID, CLAUDE_COMPOSER, 2)
  await runtime.serializeMainTerminalBuffer(PTY_ID)
  await vi.advanceTimersByTimeAsync(10_000)
  const pty = probeInternals(runtime).ptysById.get(PTY_ID)!
  pty.lastAgentStatus = 'permission'
  pty.lastAgentStatusObservedLive = true
  reads.mockClear()
  return { db, runtime, write, reads }
}
