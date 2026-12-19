import { rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { afterEach, expect, it, vi } from 'vitest'
import {
  createBoundRun,
  createDatabase,
  createRuntime,
  insertDirectRunMessage,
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
  vi.restoreAllMocks()
  for (const directory of temporaryDirectories.splice(0)) {
    rmSync(directory, { recursive: true, force: true })
  }
})

// Codex 0.177's fresh rest screen: no title status, and no OSC 7501 once a reattach missed it.
const CODEX_READY_SCREEN =
  '\x1b[H\x1b[2J  >_ OpenAI Codex (v0.177.3)\r\n     /tmp/project\r\n  permissions: YOLO mode\r\n\r\n' +
  '\u203a Ask Codex to do anything\r\n\r\n  gpt-5.5 medium \u00b7 Context 0% used\x1b[5;3H'

// A null launch agent is a manually started Codex, found by foreground discovery; Claude stays out.
it.each([
  ['codex', 'codex'],
  ['codex', null],
  ['claude', 'claude']
] as const)(
  'admits a statusless Codex ready screen only for Codex (%s pane, launched as %s)',
  async (agent, launchAgent) => {
    vi.useFakeTimers()
    const db = createDatabase('orca-codex-mail-admission-')
    const { runtime, write } = await createRuntime(db, {
      launchAgent,
      foregroundProcess: agent,
      size: { cols: 80, rows: 24 }
    })
    try {
      await runtime.listTerminals()
      runtime.onPtyData(PTY_ID, CODEX_READY_SCREEN, 1)
      await runtime.serializeMainTerminalBuffer(PTY_ID)
      await vi.advanceTimersByTimeAsync(4_000)
      const run = createBoundRun(db, 'Statusless terminal')
      const message = insertDirectRunMessage(db, run.id, 'Read this while idle')
      runtime.deliverPendingMessagesForHandle(TERMINAL_HANDLE)
      await vi.advanceTimersByTimeAsync(10_000)

      if (agent === 'codex') {
        expect(db.getMessageById(message.id)?.delivered_at).toEqual(expect.any(String))
        expect(pointerCount(write)).toBe(1)
        expect(write.mock.calls.filter(([, payload]) => payload === '\r')).toHaveLength(1)
        expect(runtime.readTerminalMailHold(`run:${run.id}`)).toBeNull()
      } else {
        expect(db.getMessageById(message.id)?.delivered_at).toBeNull()
        expect(pointerCount(write)).toBe(0)
        expect(runtime.readTerminalMailHold(`run:${run.id}`)?.kind).toBe('unverified')
      }
    } finally {
      db.close()
    }
  }
)

const CODEX_LABELED_HEADER =
  '\x1b[H\x1b[2J╭────╮\r\n│ >_ OpenAI Codex (v0.157.1)\r\n│\r\n' +
  '│ model:     gpt-5.5 medium\r\n│ directory: /tmp/project\r\n╰────╯\r\n\r\n'
const CODEX_HELD_SCREENS = {
  draft: `${CODEX_LABELED_HEADER}\x1b[1m›\x1b[0m hello world\r\n\r\n  gpt-5.5 medium · Context 0% used\x1b[8;14H`,
  busy:
    '\x1b[H\x1b[2J  >_ OpenAI Codex (v0.177.3)\r\n\r\n• Working (12s • esc to interrupt)\r\n\r\n' +
    '› Ask Codex to do anything\r\n\r\n  gpt-5.5 medium · Context 3% used\x1b[5;3H',
  trust:
    '\x1b[H\x1b[2J  Trust this folder? Codex can read, edit, and run files here.\r\n\r\n' +
    '› 1. Yes, continue\r\n  2. No, quit\r\n\r\n  enter continue · esc back\x1b[3;3H',
  provisional: CODEX_LABELED_HEADER.replace('gpt-5.5 medium', 'loading')
} as const

it.each(Object.entries(CODEX_HELD_SCREENS))(
  'holds statusless Codex mail behind a %s screen until ready',
  async (hold, screen) => {
    vi.useFakeTimers()
    const db = createDatabase('orca-codex-mail-hold-')
    const { runtime, write } = await createRuntime(db, {
      launchAgent: 'codex',
      foregroundProcess: 'codex',
      size: { cols: 80, rows: 24 }
    })
    try {
      await runtime.listTerminals()
      if (hold === 'draft') {
        runtime.terminalRunFacts.recordInput(PTY_ID, 'driving', 'hello world')
      }
      runtime.onPtyData(PTY_ID, screen, 1)
      await runtime.serializeMainTerminalBuffer(PTY_ID)
      await vi.advanceTimersByTimeAsync(4_000)
      const run = createBoundRun(db, 'Held Codex')
      const message = insertDirectRunMessage(db, run.id, 'Wait for the composer')
      runtime.deliverPendingMessagesForHandle(TERMINAL_HANDLE)
      await vi.advanceTimersByTimeAsync(10_000)
      expect(write).not.toHaveBeenCalled()
      expect(db.getMessageById(message.id)?.delivered_at).toBeNull()

      runtime.onPtyData(PTY_ID, CODEX_READY_SCREEN, 2)
      await runtime.serializeMainTerminalBuffer(PTY_ID)
      await vi.advanceTimersByTimeAsync(10_000)
      expect(db.getMessageById(message.id)?.delivered_at).toEqual(expect.any(String))
      expect(pointerCount(write)).toBe(1)
      expect(write.mock.calls.filter(([, payload]) => payload === '\r')).toHaveLength(1)
    } finally {
      db.close()
    }
  }
)

it('delivers to a reattached idle Codex once it repaints, without a restored status', async () => {
  vi.useFakeTimers()
  const db = createDatabase('orca-codex-mail-reattach-')
  const { runtime, write, requestRepaint } = await createRuntime(db, {
    launchAgent: 'codex',
    foregroundProcess: 'codex',
    size: { cols: 80, rows: 24 }
  })
  try {
    await runtime.listTerminals()
    runtime.onPtyData(PTY_ID, CODEX_READY_SCREEN, 1)
    await runtime.serializeMainTerminalBuffer(PTY_ID)
    await vi.advanceTimersByTimeAsync(4_000)
    runtime.startReattachedOutputClock(PTY_ID)
    const run = createBoundRun(db, 'Reattached Codex')
    const message = insertDirectRunMessage(db, run.id, 'Read after the repaint')
    runtime.deliverPendingMessagesForHandle(TERMINAL_HANDLE)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(requestRepaint).toHaveBeenCalledWith(PTY_ID)
    expect(write).not.toHaveBeenCalled()

    runtime.onPtyData(PTY_ID, CODEX_READY_SCREEN, 2)
    await runtime.serializeMainTerminalBuffer(PTY_ID)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(db.getMessageById(message.id)?.delivered_at).toEqual(expect.any(String))
    expect(pointerCount(write)).toBe(1)
    expect(write.mock.calls.filter(([, payload]) => payload === '\r')).toHaveLength(1)
  } finally {
    db.close()
  }
})
