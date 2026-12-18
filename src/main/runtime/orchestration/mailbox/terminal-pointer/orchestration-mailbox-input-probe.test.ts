import { rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AgentStatusIpcPayload } from '../../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import {
  createBoundRun,
  createRuntime,
  insertDirectRunMessage,
  PANE_KEY,
  pointerCount,
  PTY_ID,
  temporaryDirectories,
  TERMINAL_HANDLE
} from './orchestration-mailbox-notification-test-harness'
import { OrchestrationDb } from '../../db/orchestration-db'
import { PARKED_MAIL_PROBE_DELAYS_MS } from '../../../terminal/wait/parked-mail-probe'

vi.mock('electron', () => ({
  app: { getPath: vi.fn(() => tmpdir()), isPackaged: false },
  BrowserWindow: { fromId: vi.fn(() => null) },
  ipcMain: { on: vi.fn(), removeListener: vi.fn() },
  webContents: { fromId: vi.fn(() => null) }
}))

const CLAUDE_COMPOSER = '\x1b[?2031h\x1b[?2004h│ ❯  │\x1b[?25h'

function doneRow(): AgentStatusIpcPayload {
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

type ProbeInternals = {
  ptysById: Map<string, { lastAgentStatus: string | null; lastAgentStatusObservedLive: boolean }>
  agentPromptExplicitStatusFloorByPtyId: Map<string, number>
}

/** A live Claude pane whose title left a non-input status, at an idle composer. */
async function livePaneWithStaleStatus(rows: () => AgentStatusIpcPayload[]) {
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
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test-only view of the PTY record.
  const pty = (runtime as unknown as ProbeInternals).ptysById.get(PTY_ID)!
  pty.lastAgentStatus = 'permission'
  pty.lastAgentStatusObservedLive = true
  reads.mockClear()
  return { db, runtime, write, reads }
}

describe('parked mail input probe', () => {
  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
    for (const directory of temporaryDirectories.splice(0)) {
      rmSync(directory, { recursive: true, force: true })
    }
  })

  it('delivers once a fresh main-agent rest report proves the pane idle', async () => {
    const { db, runtime, write } = await livePaneWithStaleStatus(() => [doneRow()])
    const run = createBoundRun(db, 'Probe Run')
    const message = insertDirectRunMessage(db, run.id, 'While the terminal sat idle')
    runtime.deliverPendingMessagesForHandle(TERMINAL_HANDLE)
    expect(pointerCount(write)).toBe(0)

    await vi.advanceTimersByTimeAsync(PARKED_MAIL_PROBE_DELAYS_MS[0])
    await vi.advanceTimersByTimeAsync(10_000)

    expect(pointerCount(write)).toBe(1)
    expect(db.getMessageById(message.id)?.delivered_at).toEqual(expect.any(String))
    db.close()
  })

  it('stops probing after the bound and leaves the mail for check', async () => {
    const { db, runtime, write, reads } = await livePaneWithStaleStatus(() => [])
    const run = createBoundRun(db, 'Bound Run')
    const message = insertDirectRunMessage(db, run.id, 'Nothing will change')
    runtime.deliverPendingMessagesForHandle(TERMINAL_HANDLE)
    await vi.advanceTimersByTimeAsync(
      1_000 + PARKED_MAIL_PROBE_DELAYS_MS.reduce((a, b) => a + b, 0)
    )

    expect(pointerCount(write)).toBe(0)
    const probes = reads.mock.calls.length
    expect(probes).toBeGreaterThan(0)
    await vi.advanceTimersByTimeAsync(600_000)
    expect(reads.mock.calls.length).toBe(probes)
    expect(db.getMessageById(message.id)?.delivered_at).toBeFalsy()
    db.close()
  })

  it('retries every mailbox waiting on the same terminal', async () => {
    // A coordinator of several Runs: each mailbox's arrival must keep its own probe target.
    const { db, runtime } = await livePaneWithStaleStatus(() => [doneRow()])
    const runA = createBoundRun(db, 'Run A')
    const runB = createBoundRun(db, 'Run B')
    const msgA = db.insertMessage({
      from: 'term_sender',
      to: `run:${runA.id}`,
      runId: runA.id,
      subject: 'For Run A',
      type: 'status'
    })
    const msgB = db.insertMessage({
      from: 'term_sender',
      to: `run:${runB.id}`,
      runId: runB.id,
      subject: 'For Run B',
      type: 'status'
    })
    runtime.deliverPendingMessagesForHandle(`run:${runA.id}`)
    runtime.deliverPendingMessagesForHandle(`run:${runB.id}`)
    await vi.advanceTimersByTimeAsync(PARKED_MAIL_PROBE_DELAYS_MS[0])
    await vi.advanceTimersByTimeAsync(10_000)

    expect(db.getMessageById(msgA.id)?.delivered_at).toEqual(expect.any(String))
    expect(db.getMessageById(msgB.id)?.delivered_at).toEqual(expect.any(String))
    db.close()
  })

  it('does not adopt a rest older than the provider generation', async () => {
    // A same-PTY provider reset raises the floor; a row from the predecessor must not be adopted.
    const predecessor = doneRow()
    const { db, runtime, write } = await livePaneWithStaleStatus(() => [predecessor])
    const internals = runtime as unknown as ProbeInternals
    internals.agentPromptExplicitStatusFloorByPtyId.set(PTY_ID, predecessor.receivedAt + 1)
    const run = createBoundRun(db, 'Generation Run')
    const message = insertDirectRunMessage(db, run.id, 'After a provider reset')
    runtime.deliverPendingMessagesForHandle(TERMINAL_HANDLE)
    await vi.advanceTimersByTimeAsync(
      10_000 + PARKED_MAIL_PROBE_DELAYS_MS.reduce((sum, delay) => sum + delay, 0)
    )

    expect(pointerCount(write)).toBe(0)
    expect(db.getMessageById(message.id)?.delivered_at).toBeFalsy()
    db.close()
  })

  it('still refuses when the retained output shows a blocked prompt', async () => {
    const { db, runtime, write } = await livePaneWithStaleStatus(() => [doneRow()])
    runtime.onPtyData(PTY_ID, '\r\n  Permission required\r\n  Allow once  Reject\r\n', 3)
    await runtime.serializeMainTerminalBuffer(PTY_ID)
    const run = createBoundRun(db, 'Blocked Run')
    const message = insertDirectRunMessage(db, run.id, 'While a prompt is open')
    runtime.deliverPendingMessagesForHandle(TERMINAL_HANDLE)
    await vi.advanceTimersByTimeAsync(
      1_000 + PARKED_MAIL_PROBE_DELAYS_MS.reduce((a, b) => a + b, 0)
    )

    expect(pointerCount(write)).toBe(0)
    expect(db.getMessageById(message.id)?.delivered_at).toBeFalsy()
    db.close()
  })
})
