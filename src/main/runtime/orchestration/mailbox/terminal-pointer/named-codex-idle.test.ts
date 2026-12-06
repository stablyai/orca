import { rmSync } from 'node:fs'
import { afterEach, expect, it, vi } from 'vitest'
import type { TerminalSideEffectBatch } from '../../../../../shared/terminal/output/terminal-side-effect-facts'
import { rememberPaneKeyForPty, paneKeyPtyId, ptyPaneKey } from '../../../../ipc/pty/pane/key-state'
import { mainProcessState } from '../../../../startup/main-process-state'
import { driveSyntheticTitleFromHookStatus } from '../../../../startup/main-window/synthetic-title-runtime'
import {
  createBoundRun,
  createDatabase,
  createRuntime,
  insertDirectRunMessage,
  PANE_KEY,
  PTY_ID,
  temporaryDirectories
} from './orchestration-mailbox-notification-test-harness'

vi.mock('../../../../startup/main-process-state', () => ({
  mainProcessState: { core: { runtime: null }, mainWindow: null, store: null }
}))

afterEach(() => {
  mainProcessState.core.runtime = null
  paneKeyPtyId.delete(PANE_KEY)
  ptyPaneKey.delete(PTY_ID)
  vi.useRealTimers()
  for (const directory of temporaryDirectories.splice(0)) {
    rmSync(directory, { recursive: true, force: true })
  }
})

it.each([
  { name: 'Release notes', automatic: false, permission: false },
  { name: 'Summarize recent changes', automatic: true, permission: false },
  { name: 'Cedar', automatic: false, permission: true }
])(
  'settles a named Codex turn and routes idle mail ($name)',
  async ({ name, automatic, permission }) => {
    vi.useFakeTimers()
    const db = createDatabase('orca-named-codex-idle-')
    const batches: TerminalSideEffectBatch[] = []
    const { runtime, write } = await createRuntime(db, {
      onTerminalSideEffects: (batch) => batches.push(batch),
      checkHookAgentPresence: async () => 'live',
      foregroundProcess: 'codex'
    })
    mainProcessState.core.runtime = runtime
    rememberPaneKeyForPty(PTY_ID, PANE_KEY)
    let seq = 0
    const title = `${name} | mailbox`
    const hook = (state: 'working' | 'blocked' | 'done') =>
      driveSyntheticTitleFromHookStatus({
        paneKey: PANE_KEY,
        payload: { agentType: 'codex', state }
      })
    const paint = async (label: string, screen = '') => {
      runtime.onPtyData(PTY_ID, `\x1b]0;${label}\x07${screen}`, ++seq)
      await runtime.serializeMainTerminalBuffer(PTY_ID)
    }
    const status = () => runtime['ptysById'].get(PTY_ID)?.lastAgentStatus
    const idleFacts = () =>
      batches.flatMap(({ facts }) => facts.filter(({ kind }) => kind === 'agent-idle'))

    try {
      await runtime.listTerminals()
      if (automatic) {
        // Codex starts with the project alone and auto-names the thread during its first turn.
        await paint('mailbox')
        hook('working')
        await paint(`⠙ ${title}`)
        hook('done')
      }
      await paint(title)
      hook('working')
      if (permission) {
        hook('blocked')
        expect(runtime.getTrackedPtyTitle(PTY_ID)).toBe('Codex - action required')
        expect(status()).toBe('permission')
        hook('working')
      } else if (!automatic) {
        // Stop can precede Codex's final native title frame.
        await paint(`⠙ ${title}`)
      }
      const activeStatus = status()

      const run = createBoundRun(db, 'Deliver to a named Codex pane')
      insertDirectRunMessage(db, run.id, 'Mail during the named turn')

      batches.length = 0
      hook('done')
      expect(runtime.getTrackedPtyTitle(PTY_ID)).toBe(title)
      expect(status()).toBe('idle')
      expect(idleFacts()).toEqual([{ kind: 'agent-idle', title, status: 'idle' }])
      await paint(title, '\x1b[H\x1b[2J\x1b[1m›\x1b[0m \r\n\r\n  gpt-5.4 high · ~/mailbox')
      hook('done')
      expect(runtime.getTrackedPtyTitle(PTY_ID)).toBe(title)
      expect(status()).toBe('idle')
      expect(activeStatus).toBe('working')
      expect(idleFacts()).toEqual([{ kind: 'agent-idle', title, status: 'idle' }])
      await vi.advanceTimersByTimeAsync(10_000)
      expect(write.mock.calls.map(([, data]) => data)).toEqual([
        expect.stringContaining('You have 1 orchestration message'),
        '\r'
      ])
      hook('working')
      await paint(title)
      expect(status()).toBe('working')
    } finally {
      await runtime.onPtyExit(PTY_ID, 0)
      db.close()
    }
  }
)
