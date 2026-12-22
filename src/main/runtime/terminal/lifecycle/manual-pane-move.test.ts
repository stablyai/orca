import { writeFile } from 'node:fs/promises'
import { setupMove } from './manual-pane-move.test-fixture'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { OrchestrationDb } from '../../orchestration/db/orchestration-db'
import {
  PANE_KEY,
  TAB_ID,
  LEAF_ID,
  SECOND_TAB_ID,
  SECOND_PANE_KEY,
  WORKTREE_ID,
  PTY_ID,
  temporaryDirectories
} from '../../orchestration/mailbox/terminal-pointer/orchestration-mailbox-notification-test-harness'
import { SESSION_ID } from './worker-in-place-replacement.test-fixture'
import { registerBoundPty } from '../layout/bind-first-pane.test-fixture'
import { AutomaticPaneMover } from '../../session-lifecycle/projection/automatic-pane-move'
import { ACCOUNT_MOVE_CONTINUATION } from '../../../../shared/agent-session/lifecycle/stopping/account-move-continuation'
import { inspectManualPaneMove } from '../../session-lifecycle/projection/manual-pane-move'
import { scanAutomaticPaneHolders } from '../../session-lifecycle/projection/automatic-pane-holders'
import type { AgentPhase } from '../../../../shared/agent-status/lifecycle/agent-transitions'
vi.mock('electron', () => ({
  app: { getPath: vi.fn(() => tmpdir()), isPackaged: false },
  BrowserWindow: { fromId: vi.fn(() => null) },
  ipcMain: { on: vi.fn(), removeListener: vi.fn() },
  webContents: { fromId: vi.fn(() => null) }
}))
beforeEach(() => {
  vi.useFakeTimers({ now: 1_800_000_000_000 })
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
  ['drag', 'working', 'working', 'untouched', 'none', 'not_local'],
  ['stop failed', 'working', 'working', 'stop_failed', 'none', 'stop_failed'],
  ['no turn', 'rest', 'rest', 'untouched', 'none', 'unknown_session'],
  ['lost reply', 'working', 'working', 'stopped', 'none', 'create_failed'],
  ['claim throws', 'working', 'working', 'untouched', 'none', 'preflight_failed'],
  ['history throws', 'working', 'working', 'untouched', 'none', 'history_unavailable'],
  ['clock rollback', 'working', 'working', 'untouched', 'none', 'timeout'],
  ['unsent idle', 'rest', 'rest', 'moved', 'none', null],
  ['unsent working', 'working', 'working', 'moved', 'started', null],
  ['ordinary', 'needs-you', 'needs-you', 'moved', 'started', null],
  ['question', 'needs-you', 'needs-you', 'moved', 'started', null],
  ['finished', 'working', 'done', 'moved', 'none', null],
  ['idle', 'done', 'rest', 'moved', 'none', null],
  ['new turn', 'rest', 'working', 'untouched', 'none', 'turn_started'],
  ['lost assignment', 'working', 'working', 'untouched', 'none', 'worker_unavailable'],
  ['failed create', 'working', 'working', 'stopped', 'none', 'create_failed'],
  ['superseded', 'working', 'working', 'stopped', 'none', 'superseded'],
  ['early timeout', 'working', 'working', 'untouched', 'none', 'timeout'],
  ['history', 'rest', 'rest', 'untouched', 'none', 'history_unavailable'],
  ['late stop', 'working', 'working', 'stopped', 'none', 'timeout'],
  ['late bind', 'working', 'working', 'moved', 'refused', 'timeout'],
  ['new input', 'working', 'working', 'moved', 'refused', 'followup_refused'],
  ['dialog', 'working', 'working', 'moved', 'refused', 'followup_refused'],
  ['wrong session', 'working', 'working', 'stopped', 'none', 'wrong_successor'],
  ['unholdable', 'working', 'working', 'untouched', 'none', 'worker_unavailable'],
  ['kept', 'working', 'working', 'moved', 'started', 'kept_old_account'],
  ['unconfirmed', 'working', 'working', 'moved', 'unconfirmed', 'timeout'],
  ['after enter', 'working', 'working', 'moved', 'started', 'superseded']
] as const)('%s', async (scenario, initial, final, stage, prompt, reason) => {
  const file = scenario === 'new input' ? join(temporaryDirectories[0], 'worker.db') : ':memory:'
  const db = new OrchestrationDb(file)
  try {
    const { agent, runtime, store, pane, busy, id, launchConfig, terminal } = await setupMove(
      db,
      scenario,
      initial
    )
    if (scenario === 'new input') {
      runtime['_orchestrationDb'] = null
      runtime['orchestrationDbPath'] = () => file
    }
    if (agent === 'claude') {
      const transcriptPath = join(temporaryDirectories[0], 'session.jsonl')
      if (scenario !== 'no turn') {
        await writeFile(transcriptPath, JSON.stringify({ type: 'user', sessionId: SESSION_ID }))
      }
      Object.assign(pane.session, { transcriptPath })
    }
    let phase: AgentPhase = initial
    const mover = new AutomaticPaneMover({
      isSwitchingEnabled: () => false,
      phaseOf: () => phase,
      paneRestartDispatchId: (key) => runtime.paneRestartDispatchId(key),
      capturePaneRestartWorker: (p) => runtime.capturePaneRestartWorker(p),
      restartRefusalBeforeStop: (p) => runtime['restartRefusalBeforeStop'](p),
      restartAgentPaneInPlace: (...args) => runtime.restartAgentPaneInPlace(...args)
    })
    const prompts: string[] = []
    const saved = () =>
      store.getWorkspaceSession?.('local').sleepingAgentSessionsByPaneKey?.[PANE_KEY]
        ?.providerSession.id
    let checkpoint: string | undefined
    const controller = runtime['ptyController']!
    controller.prepareCodexAccountRestart = async ({ stop }) => {
      await stop()
      return { release: () => {}, keptOldAccount: scenario === 'kept' }
    }
    if (scenario === 'claim throws') {
      controller.claimStablePaneCreate = () => {
        throw new Error('claim')
      }
    }
    const commands: unknown[] = []
    controller.spawn = async (opts) => {
      commands.push(opts.command)
      if (scenario === 'lost reply') {
        throw new Error('Connection lost')
      }
      if (scenario === 'failed create' && commands.length === 1) {
        throw new Error(
          'Daemon failed to spawn shell "/bin/zsh" with cwd "/tmp/mailbox": posix_spawnp failed.'
        )
      }
      registerBoundPty(runtime, 'new', WORKTREE_ID, null, {
        tabId: TAB_ID,
        leafId: LEAF_ID,
        incarnationId: 'inc',
        agentLaunchAuthority: { launchToken: 'launch-new', launchAgent: agent }
      })
      if (scenario === 'late bind') {
        vi.setSystemTime(1_800_000_005_000)
      }
      runtime.restartResume.observePaneAgents([{ paneKey: PANE_KEY, sessionId: SESSION_ID }])
      return {
        id: 'new',
        incarnationId: 'inc',
        launchAgent: agent,
        launchToken: opts.launchToken,
        launchConfig: opts.launchConfig,
        resumeProviderSession:
          scenario === 'wrong session'
            ? { ...pane.session, id: 'other' }
            : opts.resumeProviderSession
      }
    }
    const exits: string[] = []
    controller.write = (_, text) => {
      prompts.push(text)
      if (text === '\r' && scenario === 'after enter') {
        current = false
      }
      return true
    }
    let current = true
    controller.stopAndWait = async (ptyId) => {
      checkpoint = saved()
      exits.push(ptyId)
      if (scenario === 'stop failed') {
        return false
      }
      if (scenario === 'late stop') {
        vi.setSystemTime(1_800_000_005_000)
      }
      await runtime.onPtyExit(ptyId, 0, 'mailbox-incarnation', { hostExitConfirmed: true })
      if (scenario === 'superseded') {
        current = false
      }
      return true
    }
    const gate = Promise.withResolvers<void>()
    const activity = runtime['getAgentPromptActivity'].bind(runtime)
    Object.assign(runtime, {
      getAgentPromptActivity: (handle: string, id: string) => ({
        ...activity(handle, id),
        workingSequence: scenario !== 'unconfirmed' && prompts.includes('\r') ? 1 : 0
      }),
      resolveMobileSessionResumeCommand: () => ({
        command: `${agent} --resume ${SESSION_ID}`,
        launchAgent: agent
      }),
      captureAgentRestartHistorySeed: async () => {
        if (scenario === 'history throws') {
          throw new Error('history')
        }
        if (scenario === 'clock rollback') {
          await gate.promise
        }
        phase = final
        if (scenario === 'lost assignment') {
          db.completeDispatch(id!)
        }
        return { busy: scenario === 'history' }
      },
      waitForFreshWorkerComposer: async () => ({
        satisfied: scenario !== 'dialog',
        status: scenario === 'dialog' ? 'blocked' : 'ready'
      }),
      readLaunchedAgentForeground: async () => {
        if (scenario === 'new input') {
          runtime.terminalRunFacts.recordInput('new', 'driving', 'my draft')
        }
        return 'agent'
      },
      launchedAgentHostProvesAgent: () => true
    })
    if (scenario.startsWith('unsent')) {
      runtime.terminalRunFacts.recordInput(PTY_ID, 'driving', 'unsent text')
      runtime.onPtyData(PTY_ID, '❯ unsent text', 1)
    }
    const { snapshot } = await scanAutomaticPaneHolders(terminal, 'b')
    if (scenario === 'idle') {
      snapshot.paneKeyByPty.set(PTY_ID, PANE_KEY.replace(/^[^:]+/, 'prior-tab'))
    }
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
    if (scenario === 'unholdable' || scenario === 'no turn') {
      expect(offer).toEqual({ moved: false, reason })
      expect(exits).toEqual([])
      return
    }
    if (!('move' in offer)) {
      throw new Error(offer.reason)
    }
    expect(offer.busy).toBe(busy)
    if (scenario === 'early timeout') {
      vi.setSystemTime(1_800_000_005_000)
    }
    const dragged = `${SECOND_TAB_ID}:${LEAF_ID}`
    if (scenario === 'drag') {
      controller.claimStablePaneCreate = () => {
        const layout = store.getWorkspaceSession!('local')
        const record = layout.sleepingAgentSessionsByPaneKey![PANE_KEY]
        store.setWorkspaceSession!(
          {
            ...layout,
            sleepingAgentSessionsByPaneKey: {
              [dragged]: { ...record, paneKey: dragged, tabId: SECOND_TAB_ID }
            },
            terminalLayoutsByTabId: { [SECOND_TAB_ID]: layout.terminalLayoutsByTabId[TAB_ID] },
            tabsByWorktree: {
              [WORKTREE_ID]: [{ ...layout.tabsByWorktree[WORKTREE_ID][0], id: SECOND_TAB_ID }]
            }
          },
          'local'
        )
        return () => {}
      }
    }
    const moving = offer.move()
    await vi.advanceTimersByTimeAsync(4500)
    const result = await moving
    if (scenario === 'clock rollback') {
      vi.setSystemTime(1_800_000_000_000)
      gate.resolve()
      await vi.advanceTimersByTimeAsync(100)
    }
    expect(result).toMatchObject({ stage, prompt, reason })
    expect(await offer.move()).toMatchObject({ stage: 'untouched', reason: 'already_consumed' })
    expect(exits).toEqual(stage === 'untouched' ? [] : [PTY_ID])
    if (stage !== 'untouched') {
      expect(checkpoint).toBe(SESSION_ID)
    }
    if (stage === 'moved') {
      expect(saved()).toBe(SESSION_ID)
      expect(result).toMatchObject({ ptyId: 'new', keptOldAccount: scenario === 'kept' })
    }
    if (scenario === 'drag' || scenario === 'stop failed') {
      const key = scenario === 'drag' ? dragged : PANE_KEY
      expect(store.getWorkspaceSession!('local').sleepingAgentSessionsByPaneKey).toMatchObject({
        [key]: { paneKey: key, origin: 'live', capturedAt: 1 }
      })
      if (stage === 'stop_failed') {
        expect(result).toMatchObject({ stillRunning: true })
      }
    } else if (scenario === 'idle' || scenario === 'failed create') {
      expect(
        store.getWorkspaceSession!('local').sleepingAgentSessionsByPaneKey?.[PANE_KEY]
      ).toMatchObject({
        origin: stage === 'stopped' ? 'worktree-sleep' : 'live',
        launchConfig
      })
    } else if (stage !== 'moved') {
      expect(saved()).toBe(stage === 'stopped' ? SESSION_ID : undefined)
    }
    if (scenario === 'lost reply') {
      expect(
        runtime['agentSessionResumeClaims'].isHeld({ agent, providerSession: pane.session })
      ).toBe(true)
    }
    expect(prompts).toEqual(
      prompt === 'started' || prompt === 'unconfirmed'
        ? [
            ...(agent === 'codex' ? ['\x1b'] : []),
            `\x1b[200~${ACCOUNT_MOVE_CONTINUATION}\x1b[201~`,
            '\r'
          ]
        : []
    )
    if (scenario === 'failed create') {
      const claims = runtime['agentSessionResumeClaims']
      expect(claims.claim({ agent, providerSession: pane.session }, SECOND_PANE_KEY)).toBeNull()
      await runtime.ensureRestoredPaneStarted({
        worktreeId: WORKTREE_ID,
        tabId: TAB_ID,
        leafId: LEAF_ID
      })
      expect(commands[1]).toBe(`${agent} --resume ${SESSION_ID}`)
    }
    if (id) {
      expect(runtime.restartResume.isHeld(id)).toBe(false)
      if (scenario === 'new input') {
        runtime['_orchestrationDb']?.close()
      }
      if (stage === 'moved') {
        const dispatch = db.getDispatchContextById(id)!
        expect(dispatch.process_incarnation).toBe('new:inc')
        const reports = db.db.prepare('SELECT id FROM messages WHERE from_handle = ?')
        expect(reports.all(dispatch.assignee_handle)).toHaveLength(
          prompt === 'refused' || prompt === 'unconfirmed' ? 1 : 0
        )
      }
    }
  } finally {
    db.close()
  }
})
