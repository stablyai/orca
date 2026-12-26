import { rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { afterEach, expect, it, vi } from 'vitest'
import type { AgentStatusIpcPayload } from '../../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import {
  createBoundRun,
  createDatabase,
  createRuntime,
  driveToLiveIdle,
  insertDirectRunMessage,
  PANE_KEY,
  pointerCount,
  PTY_ID,
  temporaryDirectories,
  TERMINAL_HANDLE
} from './orchestration-mailbox-notification-test-harness'

vi.mock('electron', () => ({
  app: { getPath: vi.fn(() => tmpdir()), isPackaged: false },
  BrowserWindow: { fromId: vi.fn(() => null) },
  ipcMain: { on: vi.fn(), removeListener: vi.fn() },
  webContents: { fromId: vi.fn(() => null) }
}))

afterEach(() => {
  vi.clearAllTimers()
  vi.useRealTimers()
  for (const directory of temporaryDirectories.splice(0)) {
    rmSync(directory, { recursive: true, force: true })
  }
})

function codexRow(open: boolean, receivedAt: number): AgentStatusIpcPayload {
  return {
    paneKey: PANE_KEY,
    connectionId: null,
    agentType: 'codex',
    state: open ? 'waiting' : 'working',
    prompt: 'Build the page',
    ...(open
      ? {
          toolName: 'request_user_input_async',
          interactivePrompt: '{"questions":[{"question":"Which color?"}]}'
        }
      : {}),
    receivedAt,
    stateStartedAt: receivedAt
  }
}

async function codexAskingWithMail() {
  vi.useFakeTimers()
  const db = createDatabase('orca-codex-question-mail-hold-')
  let row: AgentStatusIpcPayload | null = null
  const { runtime, write } = await createRuntime(db, {
    foregroundProcess: 'codex',
    getAgentStatusSnapshotForPane: (paneKey) => (row && paneKey === PANE_KEY ? [row] : [])
  })
  await driveToLiveIdle(runtime)
  await vi.advanceTimersByTimeAsync(4_000)
  runtime.parts.ingestion.onPtyData(PTY_ID, '\x1b]0;⠋ Codex\x07', 2)
  row = codexRow(true, Date.now())
  const run = createBoundRun(db, 'Codex question')
  return {
    db,
    runtime,
    write,
    setRow: (next: AgentStatusIpcPayload) => (row = next),
    sendMail: () => {
      insertDirectRunMessage(db, run.id, 'Worker finished')
      runtime.deliverPendingMessagesForHandle(TERMINAL_HANDLE)
    }
  }
}

it("types no mail over Codex's open async question, and delivers mid-turn once it is answered", async () => {
  const codex = await codexAskingWithMail()
  try {
    codex.sendMail()
    // Longer than a hook row stays fresh: one command can run that long without another hook.
    for (let minute = 0; minute < 31; minute++) {
      codex.runtime.parts.ingestion.onPtyData(PTY_ID, '\x1b]0;⠋ Codex\x07', 3)
      await vi.advanceTimersByTimeAsync(60_000)
    }
    expect(codex.write).not.toHaveBeenCalled()

    codex.setRow(codexRow(false, Date.now()))
    await vi.advanceTimersByTimeAsync(10_000)
    expect(pointerCount(codex.write)).toBe(1)
  } finally {
    codex.db.close()
  }
})

it.each([
  { left: 'an earlier process', respawned: true, title: '⠋ Codex' },
  { left: 'a turn that ended', respawned: false, title: 'Codex done' }
])('delivers past a question left by $left', async ({ respawned, title }) => {
  const codex = await codexAskingWithMail()
  try {
    await vi.advanceTimersByTimeAsync(1_000)
    if (respawned) {
      codex.runtime.parts.input.agentPromptLifecycles.startGeneration(PTY_ID)
    }
    codex.runtime.parts.ingestion.onPtyData(PTY_ID, `\x1b]0;${title}\x07`, 3)
    codex.sendMail()
    await vi.advanceTimersByTimeAsync(10_000)
    expect(pointerCount(codex.write)).toBe(1)
  } finally {
    codex.db.close()
  }
})
