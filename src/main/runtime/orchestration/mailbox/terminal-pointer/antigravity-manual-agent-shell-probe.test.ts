import { rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { afterEach, expect, it, vi } from 'vitest'
import { settledWriteStub } from '../../../../providers/testing/settled-pty-write-stub'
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

function composer(prompt = '>', footer = '? for shortcuts', title = 'Inspect queued mail'): string {
  return `\x1b[H\x1b[2J\x1b]0;${title}\x07\x1b[21;1H────────────\r\n${prompt}\r\n────────────\r\n${footer}\x1b[22;2H`
}

it.skipIf(process.platform === 'win32').each([
  ['status and title with shell', 'Antigravity Ready', true, 'zsh', false],
  ['title alone with shell', 'Antigravity Ready', false, 'zsh', false],
  ['status alone with shell', 'Inspect queued mail', true, 'zsh', false],
  ['status and title with agy', 'Antigravity Ready', true, 'agy', false],
  ['status and title with node', 'Antigravity Ready', true, 'node', false],
  ['status and title with claude', 'Antigravity Ready', true, 'claude', false],
  ['remote status alone with shell', 'Inspect queued mail', true, 'zsh', true],
  ['remote status alone with agy', 'Inspect queued mail', true, 'agy', true]
] as const)(
  'checks the foreground before mailing a manually started agent: %s',
  async (_case, title, reportStatus, foregroundProcess, remoteLegacy) => {
    vi.useFakeTimers()
    const db = createDatabase('orca-agy-manual-ready-')
    const { runtime } = await createRuntime(db, {
      launchAgent: null,
      ...(remoteLegacy ? { connectionId: 'ssh-test' } : {}),
      size: { cols: 80, rows: 24 }
    })
    const write = vi.fn(() => true)
    let observationAvailable = !remoteLegacy
    let foregroundVisible = false
    const inspectProcess = vi.fn(async (ptyId: string) => ({
      foregroundProcess,
      hasChildProcesses: foregroundProcess !== 'zsh',
      foregroundObservation: {
        ptyId,
        ptyIncarnationId: 'mailbox-incarnation',
        authorityGeneration: 'test',
        observationEpoch: 1,
        capturedAgeMs: 0,
        verdict: 'observed' as const,
        source: 'pty-master' as const,
        foregroundKind: foregroundProcess === 'zsh' ? ('shell' as const) : ('non-shell' as const),
        processName: foregroundProcess
      }
    }))
    runtime.setPtyController({
      write,
      writeWithSettlement: settledWriteStub(write),
      kill: vi.fn(),
      getForegroundProcess: async () => (foregroundVisible ? foregroundProcess : null),
      supportsForegroundObservation: () => observationAvailable,
      inspectProcess,
      getSize: () => ({ cols: 80, rows: 24 })
    })
    try {
      await runtime.listTerminals()
      expect(runtime['mailForegroundShellProbe'](PTY_ID)).toBeNull()
      runtime.onPtyData(
        PTY_ID,
        `${reportStatus ? '\x1b]7501;state=done:app=antigravity\x07' : ''}${composer('>', '? for shortcuts', title)}`,
        1
      )
      await runtime.serializeMainTerminalBuffer(PTY_ID)
      await vi.advanceTimersByTimeAsync(4_000)
      expect(runtime.getPaneTerminalAgent(PTY_ID)).toBeNull()
      if (reportStatus) {
        expect(runtime.idleEvidenceSource.getFirstPartyAgentStatus(PTY_ID)).toMatchObject({
          state: 'done'
        })
      } else {
        expect(runtime.idleEvidenceSource.getFirstPartyAgentStatus(PTY_ID)).toBeNull()
      }
      observationAvailable = false
      if (!remoteLegacy) {
        expect(runtime['mailForegroundShellProbe'](PTY_ID)).toBeNull()
      }
      observationAvailable = !remoteLegacy
      foregroundVisible = remoteLegacy
      const run = createBoundRun(db, 'Manual agent with ready status')
      const message = insertDirectRunMessage(db, run.id, 'Deliver only to the agent')
      runtime.deliverPendingMessagesForHandle(TERMINAL_HANDLE)
      await vi.advanceTimersByTimeAsync(10_000)

      if (foregroundProcess === 'zsh') {
        expect(db.getMessageById(message.id)?.delivered_at).toBeNull()
        expect(write).not.toHaveBeenCalled()
      } else {
        expect(pointerCount(write)).toBe(1)
        expect(db.getMessageById(message.id)?.delivered_at).toEqual(expect.any(String))
      }
      expect(inspectProcess).toHaveBeenCalled()
    } finally {
      db.close()
    }
  }
)
