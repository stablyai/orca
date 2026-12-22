import { withDurableRuntimeStore } from '../../construction/test-context/runtime-durable-store-fixture'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { OrchestrationDb } from '../../orchestration/db/orchestration-db'
import {
  createRuntime,
  PANE_KEY,
  PTY_ID,
  WORKTREE_ID,
  temporaryDirectories
} from '../../orchestration/mailbox/terminal-pointer/orchestration-mailbox-notification-test-harness'
import {
  SESSION_ID,
  seedReadyWorker,
  replacePaneWithNewProcess,
  reportResumedAgent
} from './worker-in-place-replacement.test-fixture'
import { AutomaticPaneMover } from '../../session-lifecycle/projection/automatic-pane-move'
import { inspectManualPaneMove } from '../../session-lifecycle/projection/manual-pane-move'
import { scanAutomaticPaneHolders } from '../../session-lifecycle/projection/automatic-pane-holders'
import type { OwnedMobileTerminalCreateOptions } from '../launch/mobile-terminal-create'
import { AGENT_SESSION_RESTART_CONTINUATION_MESSAGE } from '../../../../shared/agent-session/lifecycle/stopping/agent-session-restart-continuation'

vi.mock('electron', () => ({
  app: { getPath: vi.fn(() => tmpdir()), isPackaged: false },
  BrowserWindow: { fromId: vi.fn(() => null) },
  ipcMain: { on: vi.fn(), removeListener: vi.fn() },
  webContents: { fromId: vi.fn(() => null) }
}))
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: 1_800_000_000_000 })
  const home = mkdtempSync(join(tmpdir(), 'orca-manual-pane-'))
  temporaryDirectories.push(home)
  for (const key of ['HOME', 'USERPROFILE', 'ORCA_USER_DATA_PATH']) {
    vi.stubEnv(key, home)
  }
  for (const key of ['CLAUDE_CONFIG_DIR', 'CODEX_HOME', 'CODEX_SQLITE_HOME', 'GEMINI_HOME']) {
    vi.stubEnv(key, undefined)
  }
})
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  for (const dir of temporaryDirectories.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

it.each([
  'busy',
  'idle',
  'ordinary',
  'lost assignment',
  'failed create',
  'superseded',
  'refused',
  'dialog',
  'wrong session',
  'unholdable'
] as const)(
  'manual restart preserves the conversation and delivers at most once (%s)',
  async (scenario) => {
    const db = new OrchestrationDb(':memory:')
    try {
      const { runtime } = await createRuntime(db, {
        launchAgent: 'claude',
        foregroundProcess: 'claude'
      })
      const store = runtime['store']!
      if (scenario === 'failed create' || scenario === 'superseded') {
        withDurableRuntimeStore(Object.assign(store, { flushOrThrow: () => {} }))
      }
      const busy = scenario !== 'idle'
      const id =
        scenario === 'ordinary'
          ? null
          : seedReadyWorker(db, { presence: busy ? 'working' : 'resting' })
      if (!id) {
        runtime['_orchestrationDb'] = null
        runtime['orchestrationDbPath'] = () => join(temporaryDirectories[0], 'absent.db')
      }
      if (scenario === 'unholdable') {
        db.db.prepare('UPDATE worker_terminal_resources SET resume_session = NULL').run()
      }
      const pane = {
        agent: 'claude',
        pty: runtime['ptysById'].get(PTY_ID)!,
        paneKey: PANE_KEY,
        session: { key: 'session_id', id: SESSION_ID }
      } as const
      const terminal = {
        agents: ['claude'] as const,
        resumes: true,
        panes: async () => [pane],
        paneForKey: () => pane,
        paneAccount: () => 'a',
        hostAccount: () => 'b',
        paneStillMoves: () => true
      }
      const mover = new AutomaticPaneMover({
        isSwitchingEnabled: () => false,
        phaseOf: () => (busy ? 'working' : 'rest'),
        continuesAfterUsageLimit: () => true,
        paneRestartDispatchId: (key) => runtime.paneRestartDispatchId(key),
        capturePaneRestartWorker: (p) => runtime.capturePaneRestartWorker(p),
        restartRefusalBeforeStop: (p) => runtime['restartRefusalBeforeStop'](p),
        restartAgentPaneInPlace: (...args) => runtime.restartAgentPaneInPlace(...args)
      })
      const prompts: string[] = []
      const exits: string[] = []
      runtime['ptyController']!.write = (_, text) => {
        prompts.push(text)
        return true
      }
      let current = true
      runtime['ptyController']!.stopAndWait = async (ptyId) => {
        exits.push(ptyId)
        await runtime.onPtyExit(ptyId, 0, 'mailbox-incarnation', { hostExitConfirmed: true })
        if (scenario === 'superseded') {
          current = false
        }
        return true
      }
      vi.spyOn(runtime.restartResume['deps'], 'sendPrompt').mockImplementation(
        async (_, prompt) => {
          prompts.push(prompt)
          return true
        }
      )
      Object.assign(runtime, {
        resolveTerminalWorkspaceLaunchScope: async () => ({}),
        resolveMobileSessionResumeCommand: () => ({ command: `claude --resume ${SESSION_ID}` }),
        captureAgentRestartHistorySeed: async () => {
          if (scenario === 'lost assignment') {
            db.completeDispatch(id!)
          }
          return { busy: false }
        },
        createRuntimeOwnedMobileSessionTerminal: async (
          _home: string,
          _active: boolean,
          _surface: unknown,
          opts: OwnedMobileTerminalCreateOptions
        ) => {
          if (scenario === 'failed create') {
            throw new Error('spawn_failed')
          }
          opts.onPtySpawnDispatched?.()
          opts.assertManualResume?.()
          await replacePaneWithNewProcess(runtime, 'new', 'inc')
          const created = {
            handle: runtime.getTerminalHandleForPaneKey(PANE_KEY)!,
            ptyId: 'new',
            paneKey: PANE_KEY,
            worktreeId: WORKTREE_ID,
            title: null,
            incarnationId: 'inc',
            launchAgent: pane.agent,
            resumeProviderSession:
              scenario === 'wrong session'
                ? { ...pane.session, id: 'other' }
                : opts.resumeProviderSession
          }
          opts.onPtyCreated?.('new', created)
          runtime['deliverTerminalStartupFollowup'](
            created,
            { startupFollowup: opts.startupFollowup },
            false
          )
          reportResumedAgent(runtime)
          return { tab: { status: 'ready', ptyId: 'new' } }
        },
        waitForFreshWorkerComposer: async () => ({ satisfied: true, status: 'ready' }),
        readLaunchedAgentForeground: async () => 'agent',
        launchedAgentHostProvesAgent: () => true,
        readCurrentTerminalWaitScreen: async () => ({
          sequence: 1,
          lines:
            scenario === 'dialog'
              ? [' Do you want to proceed?', ' ❯ 1. Yes', '   2. No', ' esc to cancel']
              : ['❯ '],
          draft: scenario === 'refused' ? 'my draft' : undefined
        })
      })
      const { snapshot } = await scanAutomaticPaneHolders(terminal, 'b')
      const offer = await inspectManualPaneMove({
        runtime,
        mover,
        terminal,
        pane,
        holders: snapshot,
        target: 'b',
        isCurrent: () => current,
        deadline: 1_800_000_004_000
      })
      if (scenario === 'unholdable') {
        expect(offer).toEqual({ moved: false, reason: 'worker_unavailable' })
        expect(exits).toEqual([])
        return
      }
      if (!('move' in offer)) {
        throw new Error(offer.reason)
      }
      expect(offer.busy).toBe(busy)
      const result = await offer.move()
      expect(await offer.move()).toEqual({ moved: false, reason: 'already_consumed' })
      expect(exits).toEqual(scenario === 'lost assignment' ? [] : [PTY_ID])
      const accepted = scenario === 'busy' || scenario === 'ordinary'
      expect(prompts).toEqual(
        accepted ? [`\x1b[200~${AGENT_SESSION_RESTART_CONTINUATION_MESSAGE}\x1b[201~`, '\r'] : []
      )
      expect(result.moved).toBe(accepted || !busy)
      if (scenario === 'refused' || scenario === 'dialog') {
        expect(result).toEqual({ moved: false, reason: 'followup_refused' })
      }
      if (scenario === 'failed create' || scenario === 'superseded') {
        expect(
          store.getWorkspaceSession?.('local').sleepingAgentSessionsByPaneKey?.[PANE_KEY]
            ?.providerSession.id
        ).toBe(SESSION_ID)
      }
      if (id) {
        expect(runtime.restartResume.isHeld(id)).toBe(false)
        if (result.moved) {
          expect(db.getDispatchContextById(id)?.process_incarnation).toBe('new:inc')
        }
      }
    } finally {
      db.close()
    }
  }
)
