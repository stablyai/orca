import { tmpdir } from 'node:os'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  createRuntime,
  PTY_ID,
  TERMINAL_HANDLE
} from '../../orchestration/mailbox/terminal-pointer/orchestration-mailbox-notification-test-harness'
import { OrchestrationDb } from '../../orchestration/db/orchestration-db'
import {
  recordTerminalLaunchMetadata,
  resolveTerminalLaunchResult
} from '../launch/terminal-launch-result'
import { TUI_IDLE_POLL_INTERVAL_MS, TUI_IDLE_QUIESCENCE_MS } from './terminal-idle-policy'

vi.mock('electron', () => ({
  app: { getPath: vi.fn(() => tmpdir()), isPackaged: false },
  BrowserWindow: { fromId: vi.fn(() => null) },
  ipcMain: { on: vi.fn(), removeListener: vi.fn() },
  webContents: { fromId: vi.fn(() => null) }
}))

describe('tui-idle on a fresh explicit-command launch', () => {
  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('waits past control-only output after the command start until the command paints', async () => {
    vi.useFakeTimers()
    const db = new OrchestrationDb(':memory:')
    try {
      const { runtime } = await createRuntime(db, { launchAgent: null, foregroundProcess: 'node' })
      await runtime.listTerminals()
      const pty = runtime['ptysById'].get(PTY_ID)
      if (!pty) {
        throw new Error('the harness pane has no runtime record')
      }
      const spawned = { id: PTY_ID }
      recordTerminalLaunchMetadata(
        pty,
        spawned,
        resolveTerminalLaunchResult(spawned, {}),
        'npm run dev'
      )
      // A full-screen program's setup bytes, the last escape split across reads.
      for (const data of ['\x1b]133;C\x07\x1b[?1049h\x1b[?25l\r\n', '\x1b[', '31m']) {
        runtime.onPtyData(PTY_ID, data, Date.now())
      }
      const waiting = runtime
        .waitForTerminal(TERMINAL_HANDLE, {
          condition: 'tui-idle',
          timeoutMs: TUI_IDLE_QUIESCENCE_MS * 5
        })
        .catch((error: Error) => error.message)
      await vi.dynamicImportSettled()
      await vi.advanceTimersByTimeAsync(TUI_IDLE_QUIESCENCE_MS * 2)
      let settled = false
      void waiting.then(() => (settled = true))
      await vi.advanceTimersByTimeAsync(0)
      expect(settled).toBe(false)

      runtime.onPtyData(PTY_ID, 'Ready on http://localhost:3000\r\n', Date.now())
      await vi.advanceTimersByTimeAsync(TUI_IDLE_QUIESCENCE_MS + TUI_IDLE_POLL_INTERVAL_MS)
      await expect(waiting).resolves.toMatchObject({ satisfied: true })
    } finally {
      db.close()
    }
  })
})
