import { rmSync } from 'node:fs'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { SleepingAgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-resume'
import { getDefaultWorkspaceSession } from '../../../../shared/orca-profiles/constants'
import { NEWER_DAEMON_HOLD_ERROR } from '../../../../shared/terminal/daemon/newer-daemon-hold'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../shared/workspace-layout/layout-owner-switch'
import type { LayoutCommand } from '../../../../shared/workspace-layout/workspace-layout-command-types'
import { resolveHostId } from '../../../persistence/loading-store/workspace-sessions/session-host-partitions'
import { applyCommandToSession } from '../../../persistence/terminal-topology/pane-admission/terminal-pane-admission'
import { committingSpawn, registerBoundPty } from '../layout/bind-first-pane.test-fixture'
import { storeOf } from '../layout/profile-session-store.test-fixture'
import type { LayoutCommandRunOptions } from '../layout/runtime-layout-apply'
import type { RuntimePtyController } from '../lifecycle/runtime-pty-controller-contract'
import { windowTabCreateReply } from '../launch/window-tab-start-inputs'
import {
  createDatabase,
  createRuntime,
  temporaryDirectories,
  WORKTREE_ID
} from '../../orchestration/mailbox/terminal-pointer/orchestration-mailbox-notification-test-harness'
import { PaneStarter, type RestoredPaneTrigger } from './restored-pane-start'

const WIN_TAB_ID = '55555555-5555-4555-8555-555555555555'
const WIN_LEAF_ID = '66666666-6666-4666-8666-666666666666'
const WIN_PANE_KEY = `${WIN_TAB_ID}:${WIN_LEAF_ID}`

function ptyControllerOf(
  runtime: Awaited<ReturnType<typeof createRuntime>>['runtime']
): RuntimePtyController {
  const controller: RuntimePtyController | null = runtime['ptyController']
  if (!controller) {
    throw new Error('the harness sets a PTY controller')
  }
  return controller
}

function makeWindowTabCreateCommand(tabId = WIN_TAB_ID, leafId = WIN_LEAF_ID) {
  return {
    type: 'createTerminalTab' as const,
    workspace: WORKTREE_ID,
    tabId,
    leafId,
    createdAt: 10,
    creation: { defaultTitle: 'Codex', launchAgent: 'codex' as const }
  }
}

function persistSleepRecord(
  runtime: Awaited<ReturnType<typeof createRuntime>>['runtime'],
  paneKey: string,
  tabId: string,
  fields: Partial<SleepingAgentSessionRecord> = {}
): void {
  const store = storeOf(runtime)!
  const session = store.getWorkspaceSession!('local')!
  const record: SleepingAgentSessionRecord = {
    paneKey,
    tabId,
    worktreeId: WORKTREE_ID,
    agent: 'codex',
    origin: 'worktree-sleep',
    state: 'done',
    prompt: '',
    providerSession: { key: 'session_id', id: 'slept-win-session' },
    capturedAt: 10,
    updatedAt: 10,
    ...fields
  }
  store.setWorkspaceSession!(
    {
      ...session,
      sleepingAgentSessionsByPaneKey: {
        ...session.sleepingAgentSessionsByPaneKey,
        [paneKey]: record
      }
    },
    'local'
  )
}

function enableRealLayoutCommandEffects(
  runtime: Awaited<ReturnType<typeof createRuntime>>['runtime']
): void {
  const store = storeOf(runtime)!
  const getWorkspaceSession = store.getWorkspaceSession!
  const setWorkspaceSession = store.setWorkspaceSession!
  // Forward live checks, stopBeforeWrite, and onEffects through applyCommandToSession as the real profile store does.
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: RuntimeStore['applyLayoutCommand'] accepts the 3rd LayoutCommandRunOptions argument.
  ;(store as { applyLayoutCommand?: unknown }).applyLayoutCommand = async (
    command: LayoutCommand,
    hostIds: readonly string[] = [],
    run?: LayoutCommandRunOptions
  ) => {
    const host = resolveHostId(hostIds[0])
    const change = applyCommandToSession(
      host,
      getWorkspaceSession(host) ?? getDefaultWorkspaceSession(),
      command,
      undefined,
      run?.live
    )
    if (change.effects?.stopPtyIds.length && run?.stopBeforeWrite) {
      if (!run.stopBeforeWrite(change.effects.stopPtyIds)) {
        return change.value
      }
    }
    if (change.session) {
      setWorkspaceSession(change.session, host)
    }
    if (change.effects) {
      run?.onEffects?.(change.effects)
    }
    return change.value
  }
}

describe('PaneStarter forget(ptyId) after live ensureStarted', () => {
  it('restarts on daemon replacement even after ensureStarted saw the terminal live', async () => {
    const pane = { worktreeId: 'wt', tabId: WIN_TAB_ID, leafId: WIN_LEAF_ID }
    const live = new Set<string>()
    let bound: string | undefined
    const starts: string[] = []
    const starter = new PaneStarter({
      boundPtyId: () => bound,
      isLive: (id) => live.has(id),
      start: async () => {
        const id = `pty-after-restart-${starts.length + 1}`
        starts.push(id)
        live.add(id)
        bound = id
        return { id }
      }
    })

    await starter.startWith(
      pane,
      async () => {
        live.add('pty-initial')
        bound = 'pty-initial'
        return { ptyId: 'pty-initial' }
      },
      (created) => created.ptyId
    )
    await starter.settled(WIN_PANE_KEY)
    expect(starter.isSpent(pane)).toBe(false)

    // Viewing / probing the pane while its terminal is still live hits the own-live fast path.
    await expect(starter.ensureStarted(pane)).resolves.toEqual({ id: 'pty-initial' })

    // Daemon restart replaces pty-initial (it did not end on its own) and calls forget('pty-initial').
    live.delete('pty-initial')
    starter.forget('pty-initial')

    expect(starter.isSpent(pane)).toBe(false)
    await expect(starter.ensureStarted(pane)).resolves.toEqual({ id: 'pty-after-restart-1' })
    expect(starts).toEqual(['pty-after-restart-1'])
  })
})

describe.runIf(ORCA_LAYOUT_OWNER_IS_MAIN)(
  'main-owned one-call window tabs through sleep/wake, phone open, daemon restart, and tab_exists refusal',
  () => {
    afterEach(() => {
      for (const directory of temporaryDirectories.splice(0)) {
        rmSync(directory, { recursive: true, force: true })
      }
    })

    async function createWindowTabAndSleep() {
      const db = createDatabase('orca-win-tab-sleep-')
      const { runtime } = await createRuntime(db)
      const controller = ptyControllerOf(runtime)
      const livePtys = new Set<string>(['pty-mailbox'])
      let spawnCount = 0
      controller.spawn = committingSpawn(runtime, async () => {
        spawnCount += 1
        const id = `pty-win-${spawnCount}`
        livePtys.add(id)
        return { id }
      })
      controller.listProcesses = async () =>
        [...livePtys].map((id) => ({
          id,
          pid: 1000,
          title: '',
          cwd: '/tmp/mailbox',
          worktreeId: WORKTREE_ID,
          connectionId: null
        }))
      controller.stopAndWait = vi.fn(async (ptyId: string) => {
        livePtys.delete(ptyId)
        await runtime.onPtyExit(ptyId, 0, undefined, { providerExitObserved: true })
        return true
      })

      const created = await runtime.startWindowTabTerminal(
        WORKTREE_ID,
        { tabId: WIN_TAB_ID, leafId: WIN_LEAF_ID },
        {
          tabCreate: makeWindowTabCreateCommand(),
          command: 'codex',
          launchAgent: 'codex'
        }
      )
      expect(created.ptyId).toBe('pty-win-1')

      // Sleep the workspace through main's real sleep path and record the slept agent session.
      const slept = await runtime.sleepTerminalsForWorktree(`id:${WORKTREE_ID}`)
      expect(slept.postStopVerified).toBe(true)
      expect(slept.stoppedPtyIds).toContain('pty-win-1')
      persistSleepRecord(runtime, WIN_PANE_KEY, WIN_TAB_ID)

      const wokenStarts: { paneKey: string; trigger: RestoredPaneTrigger }[] = []
      runtime.startRestoredPane = async (pane, trigger) => {
        const key = `${pane.tabId}:${pane.leafId}`
        wokenStarts.push({ paneKey: key, trigger })
        const id = `pty-woken-${wokenStarts.length}`
        livePtys.add(id)
        registerBoundPty(runtime, id, WORKTREE_ID, null, {
          tabId: pane.tabId,
          leafId: pane.leafId,
          incarnationId: `inc-${wokenStarts.length}`
        })
        return id
      }
      return { db, runtime, wokenStarts, livePtys }
    }

    it('wakes a slept window-created agent tab on workspace wake (resumeSleptWorkspaceAgents)', async () => {
      const slept = await createWindowTabAndSleep()
      try {
        await slept.runtime.resumeSleptWorkspaceAgents(WORKTREE_ID)
        expect(slept.wokenStarts.map((entry) => entry.paneKey)).toEqual([WIN_PANE_KEY])
      } finally {
        slept.db.close()
      }
    })

    it('reports a slept window-created tab as sleeping on settledPaneForAttach so sidebar wake starts it instead of treating it as exited', async () => {
      const slept = await createWindowTabAndSleep()
      try {
        const found = await slept.runtime.settledPaneForAttach({
          worktreeId: WORKTREE_ID,
          tabId: WIN_TAB_ID,
          leafId: WIN_LEAF_ID
        })
        expect(found.consumed).toBe(false)
        expect(found.start).toEqual({ status: 'sleeping' })
      } finally {
        slept.db.close()
      }
    })

    it('wakes a slept window-created agent tab on mailbox/CLI wake (resumeSleptPaneTerminal)', async () => {
      const slept = await createWindowTabAndSleep()
      try {
        await expect(
          slept.runtime.resumeSleptPaneForTest(WORKTREE_ID, WIN_PANE_KEY, {
            launchToken: 'mail-wake-win-1'
          })
        ).resolves.toBe(true)
        expect(slept.wokenStarts).toEqual([
          { paneKey: WIN_PANE_KEY, trigger: { launchToken: 'mail-wake-win-1' } }
        ])
      } finally {
        slept.db.close()
      }
    })

    it('wakes a slept window-created agent tab on WorkspaceSleepCoordinator.resumePane', async () => {
      const slept = await createWindowTabAndSleep()
      try {
        await expect(
          slept.runtime.resumeSleptPane(
            { worktreeId: WORKTREE_ID, tabId: WIN_TAB_ID, leafId: WIN_LEAF_ID },
            false
          )
        ).resolves.toBe(true)
        expect(slept.wokenStarts.map((entry) => entry.paneKey)).toEqual([WIN_PANE_KEY])
      } finally {
        slept.db.close()
      }
    })

    it('starts a slept window-created tab when a phone client opens it', async () => {
      const slept = await createWindowTabAndSleep()
      try {
        const result = await slept.runtime.activateMobileSessionTab(
          `id:${WORKTREE_ID}`,
          WIN_TAB_ID,
          WIN_LEAF_ID,
          { notifyClients: false, navigation: 'caller', intent: 'user' }
        )
        expect(slept.wokenStarts.map((entry) => entry.paneKey)).toEqual([WIN_PANE_KEY])
        const activatedTab = result.tabs.find(
          (tab) => tab.type === 'terminal' && tab.parentTabId === WIN_TAB_ID
        )
        expect(activatedTab).toMatchObject({ type: 'terminal', status: 'ready' })
      } finally {
        slept.db.close()
      }
    })

    it('restarts a window-created tab on daemon restart after ensureRestoredPaneStarted saw it live', async () => {
      const db = createDatabase('orca-win-tab-daemon-restart-')
      const { runtime } = await createRuntime(db)
      enableRealLayoutCommandEffects(runtime)
      try {
        const controller = ptyControllerOf(runtime)
        controller.spawn = committingSpawn(runtime, async () => ({ id: 'pty-win-live' }))

        const created = await runtime.startWindowTabTerminal(
          WORKTREE_ID,
          { tabId: WIN_TAB_ID, leafId: WIN_LEAF_ID },
          {
            tabCreate: makeWindowTabCreateCommand(),
            command: 'codex',
            launchAgent: 'codex'
          }
        )
        expect(created.ptyId).toBe('pty-win-live')

        // Live probe hits PaneStarter.ensureStarted's isOwnLive branch.
        await expect(
          runtime.ensureRestoredPaneStarted({
            worktreeId: WORKTREE_ID,
            tabId: WIN_TAB_ID,
            leafId: WIN_LEAF_ID
          })
        ).resolves.toEqual({ id: 'pty-win-live' })

        // Daemon restart kills pty-win-live as a replaced terminal and calls forgetRestoredPaneStart(ptyId).
        runtime.forgetRestoredPaneStart('pty-win-live')
        const settleRestartStop = runtime.intentionalPtyStops.mark('pty-win-live', 'replaced', null)
        await runtime.onPtyExit('pty-win-live', 0, undefined, { providerExitObserved: true })
        settleRestartStop(true)

        const restartedPanes: string[] = []
        runtime.startRestoredPane = async (pane) => {
          restartedPanes.push(`${pane.tabId}:${pane.leafId}`)
          registerBoundPty(runtime, 'pty-win-restarted', WORKTREE_ID, null, {
            tabId: pane.tabId,
            leafId: pane.leafId
          })
          return 'pty-win-restarted'
        }

        const reply = await runtime.applyLayoutCommand({
          type: 'startPane',
          workspace: WORKTREE_ID,
          tabId: WIN_TAB_ID,
          paneKey: WIN_PANE_KEY
        })
        expect(reply.ok).toBe(true)
        // Let onEffects startRestoredPane settle.
        await new Promise((resolve) => setImmediate(resolve))
        expect(restartedPanes).toEqual([WIN_PANE_KEY])
      } finally {
        db.close()
      }
    })

    it('does not poison consumed on a refused tab_exists create, so a fresh create of that pane starts', async () => {
      const db = createDatabase('orca-win-tab-exists-refusal-')
      const { runtime } = await createRuntime(db)
      enableRealLayoutCommandEffects(runtime)
      try {
        // WIN_TAB_ID already exists under another leaf, so a create with WIN_LEAF_ID is refused as tab_exists.
        const existingLeafId = '77777777-7777-4777-8777-777777777777'
        const existing = await runtime.applyLayoutCommand(
          makeWindowTabCreateCommand(WIN_TAB_ID, existingLeafId)
        )
        expect(existing.ok).toBe(true)

        const refused = await windowTabCreateReply(
          runtime.startWindowTabTerminal(
            WORKTREE_ID,
            { tabId: WIN_TAB_ID, leafId: WIN_LEAF_ID },
            {
              tabCreate: makeWindowTabCreateCommand(WIN_TAB_ID, WIN_LEAF_ID),
              command: 'codex',
              launchAgent: 'codex'
            }
          )
        )
        expect(refused).toEqual({ refused: 'tab_exists' })

        // Close the existing tab (cleanup) and create a fresh unbound tab with (WIN_TAB_ID, WIN_LEAF_ID).
        const closed = await runtime.applyLayoutCommand({
          type: 'closeTabs',
          workspace: WORKTREE_ID,
          tabIds: [WIN_TAB_ID]
        })
        expect(closed.ok).toBe(true)
        const recreated = await runtime.applyLayoutCommand({
          type: 'createTerminalTab',
          workspace: WORKTREE_ID,
          tabId: WIN_TAB_ID,
          leafId: WIN_LEAF_ID,
          createdAt: 20,
          creation: { defaultTitle: 'Fresh' }
        })
        expect(recreated.ok).toBe(true)

        const startedPanes: string[] = []
        runtime.startRestoredPane = async (pane) => {
          startedPanes.push(`${pane.tabId}:${pane.leafId}`)
          registerBoundPty(runtime, 'pty-fresh-after-refusal', WORKTREE_ID, null, {
            tabId: pane.tabId,
            leafId: pane.leafId
          })
          return 'pty-fresh-after-refusal'
        }

        const started = await runtime.applyLayoutCommand({
          type: 'startPane',
          workspace: WORKTREE_ID,
          tabId: WIN_TAB_ID,
          paneKey: WIN_PANE_KEY
        })
        expect(started.ok).toBe(true)
        await new Promise((resolve) => setImmediate(resolve))
        expect(startedPanes).toEqual([WIN_PANE_KEY])
      } finally {
        db.close()
      }
    })

    it('reopens a held window-created tab through reopenHeldTerminalPanes even while consumed', async () => {
      const db = createDatabase('orca-win-tab-held-reopen-')
      const { runtime } = await createRuntime(db)
      try {
        const controller = ptyControllerOf(runtime)
        controller.spawn = committingSpawn(runtime, async () => ({ id: 'pty-win-held' }))

        const created = await runtime.startWindowTabTerminal(
          WORKTREE_ID,
          { tabId: WIN_TAB_ID, leafId: WIN_LEAF_ID },
          {
            tabCreate: makeWindowTabCreateCommand(),
            command: 'codex',
            launchAgent: 'codex'
          }
        )
        expect(created.ptyId).toBe('pty-win-held')

        // Terminal stops and main publishes the pane held for a newer terminal service.
        const settleStop = runtime.intentionalPtyStops.mark('pty-win-held', 'replaced', null)
        await runtime.onPtyExit('pty-win-held', 0, undefined, { providerExitObserved: true })
        settleStop(true)
        runtime['showRestoredPaneStart'](WIN_PANE_KEY, {
          failed: new Error(NEWER_DAEMON_HOLD_ERROR)
        })

        const reopenedPanes: string[] = []
        runtime.startRestoredPane = async (pane) => {
          reopenedPanes.push(`${pane.tabId}:${pane.leafId}`)
          registerBoundPty(runtime, 'pty-win-reopened', WORKTREE_ID, null, {
            tabId: pane.tabId,
            leafId: pane.leafId
          })
          return 'pty-win-reopened'
        }

        const result = await runtime.reopenHeldTerminalPanes([
          { worktreeId: WORKTREE_ID, tabId: WIN_TAB_ID, leafId: WIN_LEAF_ID }
        ])
        expect(result.reopened).toBe(true)
        expect(reopenedPanes).toEqual([WIN_PANE_KEY])
      } finally {
        db.close()
      }
    })
  }
)
