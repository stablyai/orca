import { tmpdir } from 'node:os'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  createRuntime,
  PTY_ID,
  TERMINAL_HANDLE
} from '../../orchestration/mailbox/terminal-pointer/orchestration-mailbox-notification-test-harness'
import { OrchestrationDb } from '../../orchestration/db/orchestration-db'
import { waitForWorkerStartComposer } from './launched-agent-composer-readiness'
import { TUI_IDLE_POLL_INTERVAL_MS, TUI_IDLE_QUIESCENCE_MS } from './terminal-idle-policy'

vi.mock('electron', () => ({
  app: { getPath: vi.fn(() => tmpdir()), isPackaged: false },
  BrowserWindow: { fromId: vi.fn(() => null) },
  ipcMain: { on: vi.fn(), removeListener: vi.fn() },
  webContents: { fromId: vi.fn(() => null) }
}))

// Bytes written from the kimi-code 2.11.0 source (terminal.ts, alt-screen-modes.ts, custom-editor.ts), not recorded.
const PASTE_MODE = '\x1b[?2004h'
const IDLE_REPORT = '\x1b]7501;state=idle:app=kimi-code\x1b\\'
const SPINNER = '⠋ Preparing Kimi Code…'
const COMPOSER_ROW = '\x1b[38;2;92;92;92m│\x1b[39m > \x1b[7m \x1b[27m'
const FULLSCREEN = {
  mode: 'fullscreen',
  start: `\x1b[?1049h\x1b[?7l\x1b[2J\x1b[H\x1b[?25l${PASTE_MODE}`,
  row: (text: string) => `\x1b[?2026h\x1b[30;1H\x1b[2K${text}\x1b[?25l\x1b[?2026l`
}
const REGULAR = {
  mode: 'regular',
  start: PASTE_MODE,
  row: (text: string) => `\x1b[?2026h\r\x1b[2K${text}\x1b[?2026l`
}

describe('Kimi worker start', () => {
  let db: OrchestrationDb

  beforeEach(() => {
    vi.useFakeTimers()
    db = new OrchestrationDb(':memory:')
  })

  afterEach(() => {
    db.close()
    vi.useRealTimers()
  })

  async function startKimi() {
    const { runtime } = await createRuntime(db, { launchAgent: 'kimi', foregroundProcess: 'kimi' })
    await runtime.listTerminals()
    const answered = vi.fn()
    const ready = waitForWorkerStartComposer(runtime, TERMINAL_HANDLE, 'kimi', 60_000).then(
      (result) => answered(result.satisfied),
      (error: Error) => answered(error.message)
    )
    await vi.dynamicImportSettled()
    return {
      answered,
      ready,
      paint: async (data: string) => {
        runtime.onPtyData(PTY_ID, data, Date.now())
        await vi.advanceTimersByTimeAsync(0)
      }
    }
  }

  // Kimi drops a paste sent between its idle report and its input box (#39594).
  it.each([FULLSCREEN, REGULAR])(
    'waits past the idle report for the input box in $mode mode',
    async ({ start, row }) => {
      const kimi = await startKimi()
      await kimi.paint(start)
      await kimi.paint(IDLE_REPORT)
      await kimi.paint(row(SPINNER))
      expect(kimi.answered).not.toHaveBeenCalled()

      const composer = row(COMPOSER_ROW)
      await kimi.paint(composer.slice(0, 30))
      expect(kimi.answered).not.toHaveBeenCalled()
      await kimi.paint(composer.slice(30))
      await kimi.ready
      expect(kimi.answered).toHaveBeenCalledWith(true)
    }
  )

  it('still starts on a quiet idle Kimi whose input box Orca does not recognize', async () => {
    const kimi = await startKimi()
    await kimi.paint(`${FULLSCREEN.start}${IDLE_REPORT}`)
    await kimi.paint(FULLSCREEN.row('  › '))
    await vi.advanceTimersByTimeAsync(TUI_IDLE_QUIESCENCE_MS + TUI_IDLE_POLL_INTERVAL_MS)
    await kimi.ready
    expect(kimi.answered).toHaveBeenCalledWith(true)
  })
})
