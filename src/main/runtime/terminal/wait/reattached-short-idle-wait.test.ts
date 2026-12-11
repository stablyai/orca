import { tmpdir } from 'node:os'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  createRuntime,
  PTY_ID,
  TERMINAL_HANDLE
} from '../../orchestration/mailbox/terminal-pointer/orchestration-mailbox-notification-test-harness'
import { OrchestrationDb } from '../../orchestration/db/orchestration-db'
import { agentHookServer } from '../../../agent-hooks/server/agent-hook-server'

vi.mock('electron', () => ({
  app: { getPath: vi.fn(() => tmpdir()), isPackaged: false },
  BrowserWindow: { fromId: vi.fn(() => null) },
  ipcMain: { on: vi.fn(), removeListener: vi.fn() },
  webContents: { fromId: vi.fn(() => null) }
}))

const CLAUDE_COMPOSER = '\x1b[?2031h\x1b[?2004h│ ❯  │\x1b[?25h'

describe('short tui-idle waits on a reattached idle agent', () => {
  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('asks for the repaint before a short wait expires, so a later short wait settles (#62190)', async () => {
    vi.useFakeTimers()
    const db = new OrchestrationDb(':memory:')
    try {
      const { runtime, requestRepaint } = await createRuntime(db, {
        launchAgent: 'claude',
        foregroundProcess: 'claude'
      })
      await runtime.listTerminals()
      vi.spyOn(agentHookServer, 'readRestoredAgentStatus').mockResolvedValue({ state: 'done' })
      runtime.startReattachedOutputClock(PTY_ID)
      runtime.restoreReattachedAgentStatus(PTY_ID)
      await vi.advanceTimersByTimeAsync(0)
      await runtime.serializeMainTerminalBuffer(PTY_ID)
      // An idle agent prints nothing until asked: only the host's repaint draws its composer again.
      requestRepaint.mockImplementation(async (ptyId: string) => {
        runtime.onPtyData(ptyId, CLAUDE_COMPOSER, Date.now())
        return true
      })
      const shortWait = async () => {
        const waiting = runtime
          .waitForTerminal(TERMINAL_HANDLE, { condition: 'tui-idle', timeoutMs: 100 })
          .catch((error: Error) => error.message)
        await vi.dynamicImportSettled()
        await vi.advanceTimersByTimeAsync(100)
        return waiting
      }

      await expect(shortWait()).resolves.toBe('timeout')
      expect(requestRepaint).toHaveBeenCalledTimes(1)
      // Once the repainted composer has been quiet, the next short wait settles.
      await vi.advanceTimersByTimeAsync(5_000)
      await expect(shortWait()).resolves.toMatchObject({ satisfied: true })
      expect(requestRepaint).toHaveBeenCalledTimes(1)
    } finally {
      db.close()
    }
  })
})
