import { paneStartKey } from '../recovery/restored-pane-start'
import { writeFile } from 'node:fs/promises'
import { setupMove } from './manual-pane-move.test-fixture'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { AgentSessionResumeClaims } from '../../session-lifecycle/projection/agent-session-resume-claims'
import { OrchestrationDb } from '../../orchestration/db/orchestration-db'
import {
  PANE_KEY,
  TAB_ID,
  LEAF_ID,
  SECOND_PANE_KEY,
  WORKTREE_ID,
  PTY_ID,
  temporaryDirectories
} from '../../orchestration/mailbox/terminal-pointer/orchestration-mailbox-notification-test-harness'
import { SESSION_ID } from './worker-in-place-replacement.test-fixture'
import { AutomaticPaneMover } from '../../session-lifecycle/projection/automatic-pane-move'
import { ACCOUNT_MOVE_CONTINUATION } from '#shared/agent-session/lifecycle/stopping/account-move-continuation'
import { AgentPromptActivities } from '../input/agent-prompt-activities'
import { inspectManualPaneMove } from '../../session-lifecycle/projection/manual-pane-move'
import { scanAutomaticPaneHolders } from '../../session-lifecycle/projection/automatic-pane-holders'
import type { AgentPhase } from '#shared/agent-status/lifecycle/agent-transitions'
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
  ['restarting', 'working', 'working', 'untouched', 'none', 'restart_in_progress'],
  ['claim throws', 'working', 'working', 'untouched', 'none', 'preflight_failed'],
  ['history throws', 'working', 'working', 'untouched', 'none', 'history_unavailable'],
  ['clock rollback', 'working', 'working', 'untouched', 'none', 'timeout'],
  ['unsent idle', 'rest', 'rest', 'moved', 'none', null],
  ['unsent working', 'working', 'working', 'moved', 'started', null],
  ['ordinary', 'needs-you', 'needs-you', 'moved', 'started', null],
  ['question', 'needs-you', 'needs-you', 'moved', 'started', null],
  ['finished', 'working', 'done', 'moved', 'none', null],
  ['idle', 'done', 'rest', 'moved', 'none', null],
  ['idle refused resume', 'done', 'rest', 'moved', 'none', 'agent_exited'],
  ['idle dialog', 'done', 'rest', 'moved', 'none', 'agent_not_ready'],
  ['idle unread', 'done', 'rest', 'moved', 'none', 'agent_not_ready'],
  ['new turn', 'rest', 'working', 'untouched', 'none', 'turn_started'],
  ['lost assignment', 'working', 'working', 'untouched', 'none', 'worker_unavailable'],
  ['reassigned before spawn', 'working', 'working', 'stopped', 'none', 'create_failed'],
  ['reassigned after commit', 'working', 'working', 'stopped', 'none', 'create_failed'],
  ['failed create', 'working', 'working', 'stopped', 'none', 'create_failed'],
  ['stuck create', 'working', 'working', 'stopped', 'unconfirmed', 'timeout'],
  ['superseded', 'working', 'working', 'moved', 'started', 'superseded'],
  ['early timeout', 'working', 'working', 'untouched', 'none', 'timeout'],
  ['history', 'rest', 'rest', 'untouched', 'none', 'history_unavailable'],
  ['late stop', 'working', 'working', 'moved', 'refused', 'timeout'],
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
    const fixture = await setupMove(db, scenario, initial)
    const { agent, runtime, store, pane, busy, id, launchConfig, terminal, commands, dragged } =
      fixture
    if (scenario === 'new input') {
      runtime.parts.orchestration.orchestrationDatabase.current = null
      runtime.parts.orchestration.orchestrationDbPath = () => file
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
      paneRestartDispatchId: (key) => runtime.parts.recovery.paneRestartDispatchId(key),
      capturePaneRestartWorker: (p) => runtime.parts.recovery.capturePaneRestartWorker(p),
      restartRefusalBeforeStop: (p) =>
        runtime.parts.restarts.paneRestartAdmission.refusalBeforeStop(p),
      restartAgentPaneInPlace: (...args) => runtime.parts.restarts.restartAgentPaneInPlace(...args)
    })
    Object.assign(runtime.parts.host.inputs, {
      retireAgentHookCompatibilityAuthority: (key: string, options?: { userEnded?: number }) => {
        if (options?.userEnded !== undefined) {
          runtime.parts.resume.retireExitedPaneResume(key, Date.now())
        }
      }
    })
    const prompts: string[] = []
    const saved = () =>
      store.getWorkspaceSession('local').sleepingAgentSessionsByPaneKey?.[PANE_KEY]?.providerSession
        .id
    let checkpoint: string | undefined
    const controller = runtime.parts.ptyHost.ptyController!
    controller.prepareCodexAccountRestart = async ({ stop }) => {
      await stop()
      return { release: () => {}, keptOldAccount: scenario === 'kept' }
    }
    if (scenario === 'claim throws') {
      controller.claimStablePaneCreate = () => {
        throw new Error('claim')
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
      if (scenario === 'failed create') {
        // The stopped agent quits cleanly, and its shell says so before it ends too.
        const quit = { kind: 'command-finished', exitCode: 0 } as const
        runtime.parts.ingestion.emitDaemonPtyTransientFact(ptyId, quit)
        await vi.advanceTimersByTimeAsync(0)
      }
      await runtime.parts.exits.onPtyExit(ptyId, 0, 'mailbox-incarnation', {
        hostExitConfirmed: true
      })
      if (scenario === 'superseded') {
        current = false
      }
      return true
    }
    const gate = Promise.withResolvers<void>()
    const { agents, launches, screens, startupPrompts } = runtime.parts
    const readActivity = AgentPromptActivities.prototype.read
    vi.spyOn(AgentPromptActivities.prototype, 'read').mockImplementation(function (
      this: AgentPromptActivities,
      ...args
    ) {
      return {
        ...readActivity.apply(this, args),
        workingSequence: scenario !== 'unconfirmed' && prompts.includes('\r') ? 1 : 0
      }
    })
    Object.assign(launches, {
      resolveMobileSessionResumeCommand: () => ({
        command: `${agent} --resume ${SESSION_ID}`,
        launchAgent: agent
      })
    })
    if (scenario === 'stuck create') {
      const { mobileTerminals } = runtime.parts
      const stuck = vi.spyOn(mobileTerminals, 'createRuntimeOwnedMobileSessionTerminal')
      stuck.mockReturnValue(new Promise(() => {}))
    }
    Object.assign(screens, {
      captureAgentRestartHistorySeed: async () => {
        if (scenario === 'history throws') {
          throw new Error('history')
        }
        if (scenario === 'clock rollback') {
          await gate.promise
        }
        phase = final
        if (scenario === 'lost assignment') {
          db.dispatchCompletion.completeDispatch(id!)
        }
        return { busy: scenario === 'history' }
      }
    })
    Object.assign(startupPrompts, {
      waitForFreshWorkerComposer: async () => {
        if (scenario === 'idle refused resume') {
          const refusal = '\x1b]133;C\x07cannot resume\r\n\x1b]133;D;1\x07$ '
          runtime.parts.ingestion.onPtyData('new', refusal, Date.now())
          return new Promise(() => {})
        }
        if (scenario === 'idle unread') {
          throw new Error('timeout')
        }
        const blocked = scenario.endsWith('dialog')
        return { satisfied: !blocked, status: blocked ? 'blocked' : 'ready' }
      }
    })
    Object.assign(agents, {
      readCommandMarkForeground: async () => 'shell',
      readLaunchedAgentForeground: async () => {
        if (scenario === 'new input') {
          runtime.parts.records.terminalRunFacts.recordInput('new', 'driving', 'my draft')
        }
        return scenario === 'idle refused resume' ? 'shell' : 'agent'
      },
      launchedAgentHostProvesAgent: () => true
    })
    if (scenario.startsWith('unsent')) {
      runtime.parts.records.terminalRunFacts.recordInput(PTY_ID, 'driving', 'unsent text')
      runtime.parts.ingestion.onPtyData(PTY_ID, '❯ unsent text', 1)
    }
    const { snapshot } = await scanAutomaticPaneHolders(terminal, 'b')
    if (scenario === 'idle') {
      snapshot.paneKeyByPty.set(PTY_ID, PANE_KEY.replace(/^[^:]+/, 'prior-tab'))
    }
    if (scenario === 'restarting') {
      const key = paneStartKey({ worktreeId: WORKTREE_ID, leafId: LEAF_ID })
      runtime.parts.restarts.paneRestartAdmission.restarting.set(key, null)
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
    if (['unholdable', 'no turn', 'restarting'].includes(scenario)) {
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
      expect(store.getWorkspaceSession('local').sleepingAgentSessionsByPaneKey).toMatchObject({
        [key]: { paneKey: key, origin: 'live', capturedAt: 1 }
      })
      if (stage === 'stop_failed') {
        expect(result).toMatchObject({ stillRunning: true })
      }
    } else if (scenario === 'idle' || scenario === 'failed create') {
      expect(
        store.getWorkspaceSession('local').sleepingAgentSessionsByPaneKey?.[PANE_KEY]
      ).toMatchObject({
        origin: stage === 'stopped' ? 'worktree-sleep' : 'live',
        launchConfig
      })
    } else if (stage !== 'moved') {
      expect(saved()).toBe(stage === 'stopped' ? SESSION_ID : undefined)
    }
    expect(prompts).toEqual(
      stage === 'moved' && prompt !== 'none' && prompt !== 'refused'
        ? [
            ...(agent === 'codex' ? ['\x1b'] : []),
            `\x1b[200~${ACCOUNT_MOVE_CONTINUATION}\x1b[201~`,
            '\r'
          ]
        : []
    )
    if (scenario.startsWith('reassigned')) {
      const claims = runtime.parts.resume.agentSessionResumeClaims
      const retry = claims.claim({ agent, providerSession: pane.session }, SECOND_PANE_KEY)
      expect(retry).toBeNull()
      expect(commands).toHaveLength(scenario === 'reassigned before spawn' ? 2 : 1)
    }
    if (scenario === 'superseded') {
      expect(commands).toEqual([`${agent} --resume ${SESSION_ID}`])
    }
    if (scenario === 'failed create') {
      const claims = runtime.parts.resume.agentSessionResumeClaims
      expect(claims.claim({ agent, providerSession: pane.session }, SECOND_PANE_KEY)).toBeNull()
      await runtime.parts.restoredPanes.ensureRestoredPaneStarted({
        worktreeId: WORKTREE_ID,
        tabId: TAB_ID,
        leafId: LEAF_ID
      })
      expect(commands[1]).toBe(`${agent} --resume ${SESSION_ID}`)
    }
    // A stuck restart still owns its worker's hold, which expires by itself.
    if (id && scenario !== 'stuck create') {
      expect(runtime.restartResume.isHeld(id)).toBe(false)
      if (scenario === 'new input') {
        runtime.parts.orchestration.orchestrationDatabase.current?.close()
      }
      if (stage === 'moved') {
        const dispatch = db.dispatches.getDispatchContextById(id)!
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

it('lets a terminal replace its own finished resume, never one another terminal may still write', () => {
  const session = {
    agent: 'claude',
    providerSession: { key: 'session_id', id: 'conversation' }
  } as const
  const claims = new AgentSessionResumeClaims({ reported: () => false, watchExit: () => () => {} })
  claims.claim(session, 'pane-a')!.bind('pty-a')
  expect(claims.isHeld(session)).toBe(true)
  expect(claims.claim(session, 'pane-b', undefined, true, 'pty-b')).toBeNull()
  expect(claims.isHeld(session, 'pty-a')).toBe(false)
  // A second start into the pane may still be running.
  const overlapping = claims.claim(session, 'pane-a')!
  expect(claims.claim(session, 'pane-a', undefined, true, 'pty-a')).toBeNull()
  overlapping.bind('pty-a')
  expect(claims.claim(session, 'pane-a', undefined, true, 'pty-a')).not.toBeNull()
})
