import { MAIN_WINDOW_KEY } from '#shared/window-ownership/window-claims'
import '../../../daemon/pty-subprocess/testing/mock-descendant-sweep'
import { registerDaemonPtyAdapterHarness } from '../../../daemon/providers/testing/daemon-pty-adapter-harness.test-fixture'
import { localProvider, setLocalPtyProvider } from '../../../providers/pty/registry'
import { shutdownProviderAndDetectExit } from '../../../ipc/pty/provider/shutdown-detect'
import { installPtyRuntimeController } from '../../../ipc/pty/runtime/controller'
import { applyCommandToSession } from '../../../persistence/terminal-topology/pane-admission/terminal-pane-admission'
import { mkdir, mkdtemp, rename, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as recordedOs from '#shared/agent-launch/startup/agent-resume-recorded-os'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { getAppEnvironment, setAppEnvironment } from '#shared/app-lifecycle/app-environment'
import { isMovedPaneHistorySessionId } from '#shared/orcad-migration/orcad-migration-terminal-history'
import { LAYOUT_CACHE_ORACLE_ENV } from '#shared/workspace-layout/layout-cache-oracle-diff'
import { getDefaultSettings } from '#shared/orca-profiles/constants'
import type { AgentStatusIpcPayload } from '#shared/agent-status/contracts/agent-status-ipc-payload'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import { TerminalKilledError } from '../../../daemon/providers/adapter/daemon-pty-lifecycle-errors'
import { movedPaneHistorySessionId } from '../../../persistence/migrating-orcad-catalog/terminal-history/orcad-terminal-history-installer'
import {
  _internals as paneAccountRegistryInternals,
  recordCodexPaneAccount
} from '../../../codex/configuration/homes/codex-pane-account-registry'
import * as writerLocks from '../../../codex/history/shared-store/codex-thread-writer-locks'
import * as codexRestartRuntime from '../../../pty/host-env/codex-restart-runtime'
import { paneAgentIdentity } from '../../../agent-hooks/server/panes/pane-agent-identity'
import * as wslEnv from '../../../pty/shell-startup/codex-home-wsl-env'
import { ptySpawnPaneFromIds } from '../../../pty/host-env/spawn-pane-env'
import { ptyIncarnationById, setPtyOwnership } from '../../../providers/pty/ownership-state'
import { prepareRuntimePtySpawn } from '../../../ipc/pty/runtime/spawn-preflight'
import { createRuntimePtySpawnState } from '../../../ipc/pty/runtime/spawn-state'
import * as telemetryClient from '../../../telemetry/client'
import { OrcaRuntimeService } from '../../orca-runtime'
import {
  withDurableRuntimeStore,
  withRuntimePaneAdmission
} from '../../construction/test-context/runtime-durable-store-fixture'
import {
  partialRuntimeStore,
  storeFolderWorkspace
} from '../../construction/test-context/runtime-store-partial-fixture'
import type { WindowLayoutCommand } from '../layout/runtime-layout-apply'
import type { RestoredPane } from '../recovery/restored-pane-start'

import {
  LEAF_ID,
  PANE_KEY,
  TAB_ID,
  THREAD_ID,
  prepareParentPath,
  recoveryHome,
  recoveryCases,
  codexSession,
  codexSpawnDeps,
  codexAccountHomes,
  addAccountC,
  stubCodexPromptEditor,
  failedReply,
  keptReply
} from './restart-pane-selected-account.test-fixture'

const OLD_PTY = 'pty-old'
const realPlatform = process.platform
const registeredIncarnationIds = new Set<string>([OLD_PTY])

// The selected home's index recovery reads its state DB on the foreign SQLite reader worker.
vi.mock(
  import('../../../codex/history/index/codex-state-db-backfill-recovery'),
  async (original) => ({
    ...(await original()),
    ensureCodexStateDbBackfillRecoveryStarted: async () => {}
  })
)
// No Codex CLI here, so an archived thread cannot be restored first.
vi.mock(import('../../../codex/history/archive/codex-thread-command'), () => ({
  runCodexThreadCommand: async () => false
}))

let dataDir = ''

beforeEach(async () => {
  vi.stubEnv(LAYOUT_CACHE_ORACLE_ENV, '1')
  dataDir = await mkdtemp(join(tmpdir(), 'orca-restart-pane-codex-'))
  vi.stubEnv('ORCA_USER_DATA_PATH', dataDir)
  // The system Codex home (~/.codex) is trusted for resume: keep it inside the temp dir.
  vi.stubEnv('HOME', join(dataDir, 'home'))
  vi.stubEnv('USERPROFILE', join(dataDir, 'home'))
})
afterEach(async () => {
  Object.defineProperty(process, 'platform', { configurable: true, value: realPlatform })
  for (const id of registeredIncarnationIds) {
    ptyIncarnationById.delete(id)
  }
  registeredIncarnationIds.clear()
  registeredIncarnationIds.add(OLD_PTY)
  paneAccountRegistryInternals.resetCache()
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  await rm(dataDir, { recursive: true, force: true })
})

/** A running Codex pane after a manual switch from A to B; its spawns run the real preflight. */
async function runningCodexPane(
  shareHistoryAcrossAccounts: boolean | undefined,
  agent: 'codex' | null = 'codex',
  options?: {
    hookOnly?: boolean
    plainShellTab?: boolean
    endedHookRow?: boolean
    incarnationId?: string
    moved?: true
    move?: { automaticAccountSwitching: boolean; state?: 'done' | 'working' }
  }
) {
  const repoPath = join(dataDir, 'repo')
  await mkdir(repoPath, { recursive: true })
  const folder = storeFolderWorkspace({ id: 'ws', projectGroupId: 'group', folderPath: repoPath })
  const worktreeId = 'folder:ws'
  const move = options?.move
  const { homeA, homeB, rolloutPathA } = await codexAccountHomes(dataDir, repoPath, Boolean(move))
  const settings: GlobalSettings = {
    ...getDefaultSettings(dataDir),
    automaticAccountSwitching: move?.automaticAccountSwitching ?? false,
    codexShareHistoryAcrossAccounts: shareHistoryAcrossAccounts,
    ...(move && {
      activeCodexManagedAccountId: 'acc-b',
      activeCodexManagedAccountIdsByRuntime: { host: 'acc-b', wsl: {} },
      codexManagedAccounts: [homeA, homeB].map((managedHomePath, i) => ({
        id: i ? 'acc-b' : 'acc-a',
        email: i ? 'b@example.test' : 'a@example.test',
        managedHomePath,
        createdAt: 1,
        updatedAt: 1,
        lastAuthenticatedAt: 100
      }))
    })
  }
  const hookRows = new Map<string, AgentStatusIpcPayload[]>()
  if (options?.hookOnly || options?.endedHookRow) {
    hookRows.set(PANE_KEY, [
      {
        paneKey: PANE_KEY,
        tabId: TAB_ID,
        worktreeId,
        connectionId: null,
        receivedAt: 10,
        stateStartedAt: 10,
        agentType: 'codex',
        state: 'done',
        prompt: '',
        providerSessionOnly: true,
        providerSession: { key: 'session_id', id: THREAD_ID, transcriptPath: rolloutPathA }
      }
    ])
  }
  const tabLaunchAgent = options?.plainShellTab ? undefined : (agent ?? undefined)
  let session = codexSession(worktreeId, OLD_PTY, rolloutPathA, {
    agent,
    tabLaunchAgent,
    hookOnly: options?.hookOnly,
    state: move?.state,
    moved: options?.moved
  })
  const bindPane = (ptyId: string | null): void => {
    const layout = session.terminalLayoutsByTabId[TAB_ID]!
    session = {
      ...session,
      terminalLayoutsByTabId: {
        ...session.terminalLayoutsByTabId,
        [TAB_ID]: { ...layout, ptyIdsByLeafId: ptyId ? { [LEAF_ID]: ptyId } : {} }
      }
    }
  }
  const store = withRuntimePaneAdmission(
    withDurableRuntimeStore(
      partialRuntimeStore({
        getProjectGroups: () => [],
        getProjects: () => [],
        getProjectHostSetups: () => [],
        getFolderWorkspaces: () => [folder],
        getFolderWorkspace: (id) => (id === 'ws' ? folder : undefined),
        getWorkspaceSession: () => session,
        getWorkspaceSessionHostIds: () => ['local'],
        parts: {
          sessionSnapshots: { setWorkspaceSession: (next) => (session = next) },
          ptyBindings: { persistPtyBinding: async () => true }
        },
        getSettings: () => settings,
        getAllWorktreeMeta: () => ({})
      })
    )
  )
  store.applyLayoutCommand = async (command, _hosts, run) => {
    const change = applyCommandToSession('local', session, command, undefined, run?.live)
    if (change.effects?.stopPtyIds.length) {
      expect(run?.stopBeforeWrite?.(change.effects.stopPtyIds)).toBe(true)
    }
    if (change.session) {
      session = change.session
    }
    if (change.effects && change.value.ok) {
      run?.onEffects?.(change.effects, change.value.result)
    }
    // A replacement can bind before the ordered layout write returns.
    if (command.type === 'restartPane') {
      await runtime.parts.restoredPanes.settledPaneStart(pane)
    }
    return change.value
  }
  const spawnDeps = codexSpawnDeps(settings, homeA, homeB)
  const spawned: { codexHome?: string | null; command?: string; afterOldExit?: boolean } = {}
  let launches = 0
  const killed: string[] = []
  const killedIds = new Set<string>()
  const incarnations = new Map<string, string>()
  const stoppedAndWaited: string[] = []
  let accountAtStop: string | null | undefined
  const exited = new Set<string>()
  const runtime = new OrcaRuntimeService(store, undefined, {
    getAgentProviderSessionRowsForPane: (paneKey) => hookRows.get(paneKey) ?? [],
    getPaneAgentIdentity: (paneKey, saved) =>
      paneAgentIdentity({
        paneKey,
        worktreeId,
        row: hookRows.get(paneKey)?.[0],
        savedRecord: saved ?? undefined,
        ended: options?.endedHookRow
      }),
    reconcileAgentStatusForEndedProcess: (paneKeys, sleep) => {
      if (sleep) {
        return
      }
      for (const paneKey of paneKeys) {
        hookRows.delete(paneKey)
      }
    }
  })
  if (!options?.moved) {
    const oldIncarnation = options?.incarnationId ?? 'inc-old'
    incarnations.set(OLD_PTY, oldIncarnation)
    runtime.parts.registry.registerPty(OLD_PTY, worktreeId, null, {
      tabId: TAB_ID,
      leafId: LEAF_ID,
      incarnationId: oldIncarnation
    })
    if (move) {
      setPtyOwnership(OLD_PTY, LOCAL_EXECUTION_HOST_ID)
      ptyIncarnationById.set(OLD_PTY, oldIncarnation)
      recordCodexPaneAccount(OLD_PTY, {
        selectionKey: 'host',
        accountId: 'acc-a',
        homeRoute: 'account-home'
      })
    }
  }
  installPtyRuntimeController({ ...spawnDeps, runtime, shutdownProviderAndDetectExit })
  const controller = runtime.parts.ptyHost.ptyController!
  runtime.parts.ptyHost.setPtyController({
    write: () => true,
    kill: options?.incarnationId
      ? controller.kill
      : (ptyId) => {
          killed.push(ptyId)
          killedIds.add(ptyId)
          hookRows.clear()
          void runtime.parts.exits.onPtyExit(ptyId, -1)
          return true
        },
    getForegroundProcess: async () => (move ? 'codex' : null),
    prepareCodexAccountRestart: controller.prepareCodexAccountRestart,
    stopAndWait: options?.incarnationId
      ? controller.stopAndWait
      : async (ptyId) => {
          accountAtStop = settings.activeCodexManagedAccountId
          stoppedAndWaited.push(ptyId)
          killedIds.add(ptyId)
          exited.add(ptyId)
          await runtime.parts.exits.onPtyExit(ptyId, 0, incarnations.get(ptyId) ?? 'inc-old', {
            hostExitConfirmed: true
          })
          return true
        },
    spawn: async (spawnArgs) => {
      if (spawnArgs.sessionId && killedIds.has(spawnArgs.sessionId)) {
        throw new TerminalKilledError(spawnArgs.sessionId)
      }
      launches++
      const ctx = createRuntimePtySpawnState(spawnDeps, {
        ...spawnArgs,
        persistHostSessionBinding: false
      })
      await prepareRuntimePtySpawn(
        ctx,
        codexRestartRuntime.takeRuntimeCodexAccountRestart(ptySpawnPaneFromIds(spawnArgs)?.paneKey)
      )
      const id = options?.moved ? (spawnArgs.sessionId ?? `pty-new-${launches}`) : 'pty-new'
      const incarnationId = options?.moved ? `inc-new-${launches}` : 'inc-new'
      incarnations.set(id, incarnationId)
      spawned.codexHome = ctx.selectedCodexHomePath
      spawned.command = ctx.launchCommand
      spawned.afterOldExit = exited.has(OLD_PTY)
      bindPane(id)
      runtime.parts.registry.registerPty(id, worktreeId, null, {
        tabId: TAB_ID,
        leafId: LEAF_ID,
        incarnationId
      })
      if (options?.moved) {
        setPtyOwnership(id, LOCAL_EXECUTION_HOST_ID)
        ptyIncarnationById.set(id, incarnationId)
        registeredIncarnationIds.add(id)
      }
      return { id }
    }
  })
  const pane: RestoredPane = { worktreeId, tabId: TAB_ID, leafId: LEAF_ID }
  const target = { workspace: worktreeId, tabId: TAB_ID, paneKey: PANE_KEY }
  const restartCommand: WindowLayoutCommand = { type: 'restartPane', ...target }
  return {
    runtime,
    worktreeId,
    homeA,
    homeB,
    spawned,
    launches: () => launches,
    killed,
    stoppedAndWaited,
    accountAtStop: () => accountAtStop,
    settings,
    selectA: () => {
      settings.activeCodexManagedAccountId = 'acc-a'
      settings.activeCodexManagedAccountIdsByRuntime = { host: 'acc-a', wsl: {} }
    },
    saved: () => session.sleepingAgentSessionsByPaneKey![PANE_KEY]!,
    restartCommand,
    boundPtyId: () => session.terminalLayoutsByTabId[TAB_ID]?.ptyIdsByLeafId?.[LEAF_ID],
    ensureStarted: () => runtime.parts.restoredPanes.ensureRestoredPaneStarted(pane),
    applyRestart: (windowKey?: string) =>
      runtime.parts.layout.splitWorkspaces.applyClient(restartCommand, windowKey, undefined)
  }
}

const switchingPane = (automaticAccountSwitching: boolean, state: 'done' | 'working' = 'done') =>
  runningCodexPane(true, 'codex', { move: { automaticAccountSwitching, state } })

describe('main restarting a Codex pane after a manual account switch', () => {
  describe.skipIf(realPlatform === 'win32')('daemon shutdown', () => {
    const daemon = registerDaemonPtyAdapterHarness('restart-codex-')
    const previous = localProvider
    afterEach(() => {
      setLocalPtyProvider(previous)
    })
    it.each([false, true])(
      'waits for proven exit with automatic switching %s',
      async (automaticAccountSwitching) => {
        const { adapter } = daemon
        const old = await adapter.spawn({
          sessionId: OLD_PTY,
          cols: 80,
          rows: 24,
          launchAgent: 'codex'
        })
        setLocalPtyProvider(adapter)
        const env = await runningCodexPane(undefined, 'codex', {
          hookOnly: true,
          plainShellTab: true,
          incarnationId: old.incarnationId,
          move: { automaticAccountSwitching }
        })
        adapter.onExit(
          (e) =>
            void env.runtime.parts.exits.onPtyExit(e.id, e.code, e.incarnationId, {
              providerExitObserved: true
            })
        )
        const stopped = Promise.withResolvers<void>()
        const exit = daemon.subprocess.forceKill
        daemon.subprocess.kill = () => {}
        daemon.subprocess.forceKill = () => stopped.resolve()
        const restarting = env.applyRestart()
        await Promise.race([stopped.promise, restarting])
        const early = env.launches()
        env.selectA()
        exit()
        expect(early).toBe(0)
        expect(await restarting).toMatchObject({
          ok: true,
          result: { keptOldAccount: undefined }
        })
        expect(env.launches()).toBe(1)
        expect(env.spawned.codexHome).toBe(env.homeB)
        expect(env.spawned.command).toContain(THREAD_ID)
      }
    )
  })

  const posix = it.skipIf(realPlatform === 'win32')
  const startOn = async (p: NodeJS.Platform, automatic: boolean) => {
    const env = await switchingPane(automatic)
    Object.defineProperty(process, 'platform', { configurable: true, value: p })
    return env
  }
  const expectMoved = async (
    env: Awaited<ReturnType<typeof switchingPane>>,
    home = env.homeB,
    keptOldAccount?: true
  ) => {
    expect(await env.applyRestart()).toMatchObject({
      ok: true,
      result: { ptyId: 'pty-new', keptOldAccount }
    })
    expect([env.stoppedAndWaited, env.killed, env.launches()]).toEqual([[OLD_PTY], [], 1])
    expect(env.spawned).toMatchObject({ codexHome: home, afterOldExit: true })
    expect(env.spawned.command).toContain(THREAD_ID)
  }

  posix('keeps Codex running without a window while its prompt editor is open', async () => {
    const env = await switchingPane(false)
    const closeEditor = stubCodexPromptEditor(env.runtime.parts.ptyHost.ptyController!, OLD_PTY)
    expect(await env.applyRestart()).toMatchObject(keptReply)
    expect([env.stoppedAndWaited, env.killed, env.launches()]).toEqual([[], [], 0])
    closeEditor()
    await expectMoved(env)
  })

  posix('leaves the prompt editor check of a window restart to the window', async () => {
    const env = await switchingPane(false)
    stubCodexPromptEditor(env.runtime.parts.ptyHost.ptyController!, OLD_PTY)
    expect(await env.applyRestart(MAIN_WINDOW_KEY)).toMatchObject({ result: { ptyId: 'pty-new' } })
  })
  for (const p of ['linux', 'darwin'] as const) {
    posix.each([false, true])(`unconfirmed exit (${p}, pathless %s)`, async (pathless) => {
      const env = await startOn(p, true)
      const controller = env.runtime.parts.ptyHost.ptyController!
      if (pathless) {
        delete env.saved().providerSession.transcriptPath
      }
      controller.stopAndWait = async () => false
      expect(await env.applyRestart()).toMatchObject(keptReply)
      expect(env.launches()).toBe(0)
      controller.stopAndWait = undefined
      expect(await Promise.all([env.applyRestart(), env.applyRestart()])).toMatchObject([
        keptReply,
        keptReply
      ])
      expect(env.boundPtyId()).toBe(OLD_PTY)
      expect([env.killed, env.stoppedAndWaited, env.launches()]).toEqual([[], [], 0])
    })
    posix.each([
      ['slow', false],
      ['thrown', false],
      ['slow', true],
      ['thrown', true]
    ] as const)(`moves to B on %s screen (${p}, auto %s)`, async (mode, automatic) => {
      const env = await startOn(p, automatic)
      const telemetry = vi.spyOn(telemetryClient, 'track').mockReturnValue(true)
      const spy = vi.spyOn(env.runtime.parts.screens, 'captureAgentRestartHistorySeed')
      if (mode === 'slow') {
        spy.mockResolvedValue({ busy: true })
      } else {
        spy.mockRejectedValue(new Error('read failed'))
      }
      await expectMoved(env)
      expect(telemetry).toHaveBeenCalledWith('codex_restart_result', {
        result: 'moved_without_screen'
      })
    })
    for (const mode of ['pathless', '/review']) {
      posix.each([false, true])(`resumes on B (${mode}, ${p}, auto %s)`, async (automatic) => {
        const env = await startOn(p, automatic)
        const searches = await prepareParentPath(env, mode)
        await expectMoved(env)
        expect(searches).toEqual([true])
      })
    }
    posix.each(recoveryCases)(
      `recovers if B hits its limit during stop (%s, %s, ${p})`,
      async (mode, owner) => {
        const env = await startOn(p, true)
        const searches = await prepareParentPath(env, mode)
        const home = await recoveryHome(dataDir, env.settings, OLD_PTY, owner, env.homeA)
        const controller = env.runtime.parts.ptyHost.ptyController!
        const stop = controller.stopAndWait!
        controller.stopAndWait = async (id) => {
          if (mode === 'saved' && owner === 'known') {
            env.selectA()
          }
          env.settings.accountCooldowns = {
            codex: { ...env.settings.accountCooldowns?.codex, 'acc-b': Date.now() + 60000 }
          }
          return stop(id)
        }
        await expectMoved(env, home, owner === 'known' ? true : undefined)
        expect(searches).toEqual(mode === 'saved' ? [] : [true])
      }
    )
    posix.each([false, true])(
      `moves archived conversation from same home to B (${p}, auto %s)`,
      async (automatic) => {
        const env = await startOn(p, automatic)
        const session = env.saved().providerSession
        const fileName = basename(session.transcriptPath!)
        const archive = join(env.homeA, 'archived_sessions')
        await mkdir(archive)
        await rename(session.transcriptPath!, join(archive, fileName))
        await expectMoved(env)
        await expect(stat(join(env.homeB, 'archived_sessions', fileName))).resolves.toBeDefined()
      }
    )
    posix.each(['archived', 'exhausted'])(`keeps A before stop on %s (${p})`, async (cause) => {
      const env = await startOn(p, cause !== 'archived')
      const session = env.saved().providerSession
      if (cause === 'archived') {
        const archive = join(env.homeB, 'archived_sessions')
        await mkdir(archive)
        await rename(session.transcriptPath!, join(archive, basename(session.transcriptPath!)))
      } else {
        env.settings.accountCooldowns = {
          codex: { 'acc-b': Date.now() + 60000, 'acc-a': Date.now() + 60000 }
        }
      }
      expect(await env.applyRestart()).toMatchObject(keptReply)
      expect(env.boundPtyId()).toBe(OLD_PTY)
      expect([env.killed, env.stoppedAndWaited, env.launches()]).toEqual([[], [], 0])
    })
    posix(`keeps A if the parent is missing after /review (${p})`, async () => {
      const env = await startOn(p, true)
      await rm(env.saved().providerSession.transcriptPath!)
      const searches = await prepareParentPath(env, '/review')
      expect(await env.applyRestart()).toMatchObject(keptReply)
      expect([env.stoppedAndWaited, env.launches()]).toEqual([[], 0])
      expect(searches).toContain(true)
    })
    posix.each([false, true])(
      `keeps A before stop for a pathless missing ID (${p}, auto %s)`,
      async (automatic) => {
        const env = await startOn(p, automatic)
        const session = env.saved().providerSession
        delete session.transcriptPath
        session.id = '00000000-0000-4000-8000-000000000999'
        expect(await env.applyRestart()).toMatchObject(keptReply)
        expect(env.boundPtyId()).toBe(OLD_PTY)
        expect([env.killed, env.stoppedAndWaited, env.launches()]).toEqual([[], [], 0])
      }
    )
    posix.each(['A', 'C'])(`switches from spent B to %s (${p})`, async (target) => {
      const env = await startOn(p, true)
      const home = target === 'A' ? env.homeA : await addAccountC(dataDir, env.settings)
      env.settings.accountCooldowns = { codex: { 'acc-b': Date.now() + 60000 } }
      await expectMoved(env, home)
      expect(env.accountAtStop()).toBe(target === 'A' ? 'acc-a' : 'acc-c')
    })
    posix(`keeps B if A is selected during a pathless stop (${p})`, async () => {
      const env = await startOn(p, true)
      delete env.saved().providerSession.transcriptPath
      const controller = env.runtime.parts.ptyHost.ptyController!
      const stop = controller.stopAndWait!
      controller.stopAndWait = async (id) => {
        env.selectA()
        return stop(id)
      }
      await expectMoved(env)
    })
    posix(`returns readable code and starts no second Codex on failed start (${p})`, async () => {
      const env = await startOn(p, false)
      const telemetry = vi.spyOn(telemetryClient, 'track').mockReturnValue(true)
      let spawnAttempts = 0
      env.runtime.parts.ptyHost.ptyController!.spawn = async () => {
        spawnAttempts++
        throw new Error('spawn failed')
      }
      expect(await env.applyRestart()).toMatchObject(failedReply)
      expect([env.stoppedAndWaited, spawnAttempts, env.launches()]).toEqual([[OLD_PTY], 1, 0])
      expect(telemetry).toHaveBeenCalledWith('codex_restart_result', { result: 'create_failed' })
    })
  }

  posix('advances an exhausted account on ordinary restart with automatic switching', async () => {
    const env = await switchingPane(true)
    env.selectA()
    env.settings.accountCooldowns = { codex: { 'acc-a': Date.now() + 60_000 } }
    await env.applyRestart()
    expect(env.killed).toEqual([OLD_PTY])
    expect(env.spawned.codexHome).toBe(env.homeB)
    expect(env.spawned.command).toContain(THREAD_ID)
  })

  it('keeps the thread on its account when history is not shared', async () => {
    const codexPane = await runningCodexPane(false)

    await codexPane.applyRestart()

    expect(codexPane.spawned.codexHome).toBe(codexPane.homeA)
    expect(codexPane.spawned.command).toContain(THREAD_ID)
  })

  it('does not capture pre-kill hook rows or resurrect a saved record or fallbackLaunchAgent when the agent had already ended by user', async () => {
    const endedPane = await runningCodexPane(true, 'codex', {
      plainShellTab: true,
      endedHookRow: true
    })
    endedPane.restartCommand.launchAgent = 'codex'
    await endedPane.applyRestart()
    expect(endedPane.launches()).toBe(1)
    expect(endedPane.spawned.command).toBeUndefined()
  })

  it('restarts a moved Codex pane once under a new id on the chosen account and skips the killed moved id on later starts', async () => {
    const prevEnv = getAppEnvironment()
    setAppEnvironment({
      ...prevEnv,
      getPath: (name) => (name === 'userData' ? dataDir : prevEnv.getPath(name))
    })
    const env = await runningCodexPane(true, 'codex', {
      moved: true,
      move: { automaticAccountSwitching: false }
    })
    const movedId = movedPaneHistorySessionId(env.worktreeId, PANE_KEY)
    const initial = await env.ensureStarted()
    expect(initial?.id).toBe(movedId)
    expect(isMovedPaneHistorySessionId(movedId)).toBe(true)
    recordCodexPaneAccount(movedId, {
      selectionKey: 'host',
      accountId: 'acc-a',
      homeRoute: 'account-home'
    })

    const beforeRestart = env.launches()
    const reply = await env.applyRestart()
    expect(reply).toMatchObject({ ok: true, result: { ptyId: expect.any(String) } })
    const restartedId = reply.ok ? reply.result.ptyId : undefined
    expect(restartedId).toBeTruthy()
    expect(restartedId).not.toBe(movedId)
    expect(isMovedPaneHistorySessionId(restartedId!)).toBe(false)
    expect(env.launches() - beforeRestart).toBe(1)
    expect(env.stoppedAndWaited).toEqual([movedId])
    expect(env.spawned.codexHome).toBe(env.homeB)
    expect(env.spawned.command).toContain(THREAD_ID)

    recordCodexPaneAccount(restartedId!, {
      selectionKey: 'host',
      accountId: 'acc-b',
      homeRoute: 'account-home'
    })
    const beforeSecond = env.launches()
    expect(await env.applyRestart()).toMatchObject({ ok: true })
    const secondId = env.boundPtyId()
    expect(secondId).toBeTruthy()
    expect(secondId).not.toBe(movedId)
    expect(secondId).not.toBe(restartedId)
    expect(isMovedPaneHistorySessionId(secondId!)).toBe(false)
    expect(env.launches() - beforeSecond).toBe(1)
    expect(env.spawned.command).toContain(THREAD_ID)
  })
})

describe('Windows Codex account-switch Restart through layout.apply', () => {
  beforeEach(() => {
    vi.spyOn(recordedOs, 'agentSessionRecordedOnAnotherOs').mockReturnValue(false)
    vi.spyOn(recordedOs, 'sessionPathUnopenableOnHost').mockReturnValue(false)
    vi.spyOn(wslEnv, 'isWslCodexHomeForHost').mockReturnValue(false)
    paneAccountRegistryInternals.resetCache()
    Object.defineProperty(process, 'platform', { configurable: true, value: 'win32' })
  })

  const moveAutomatically = (env: Awaited<ReturnType<typeof switchingPane>>) =>
    env.runtime.parts.restarts.restartAgentPaneInPlace(OLD_PTY, {
      agent: 'codex',
      providerSession: env.saved().providerSession,
      alreadyAtRest: true,
      useSelectedAccount: true
    })

  const moved = { ok: true, result: { ptyId: 'pty-new' } }
  const events = () => vi.spyOn(telemetryClient, 'track').mockReturnValue(true)

  it.each([false, true])(
    'shares one move after writer exit with automatic switching %s',
    async (automatic) => {
      const env = await switchingPane(automatic, 'working')
      const telemetry = events()
      const { resume, stops, layout } = env.runtime.parts
      const prior = resume.agentSessionResumeClaims.claim(
        { agent: 'codex', providerSession: env.saved().providerSession },
        PANE_KEY
      )
      expect(prior).not.toBeNull()
      prior?.bind(OLD_PTY)
      const waiting = Promise.withResolvers<void>()
      const release = Promise.withResolvers<void>()
      vi.spyOn(writerLocks, 'startCodexThreadLockProbe')
        .mockResolvedValueOnce({ answer: 'held' })
        .mockImplementationOnce(async () => {
          waiting.resolve()
          await release.promise
          return { answer: 'idle' }
        })
      const first = env.applyRestart()
      const second = env.applyRestart()
      expect(stops.stopLayoutCommandTerminals(env.restartCommand, [OLD_PTY])).toBe(false)
      await Promise.race([waiting.promise, first])
      expect(env.stoppedAndWaited).toEqual([OLD_PTY])
      expect(env.launches()).toBe(0)
      const joined = env.applyRestart()
      const record = { ...env.saved(), prompt: 'during restart', updatedAt: 20 }
      expect(
        await layout.splitWorkspaces.applyClient(
          {
            type: 'sleep',
            tabId: TAB_ID,
            workspace: env.worktreeId,
            recordOnly: true,
            records: [record]
          },
          undefined,
          undefined
        )
      ).toMatchObject({ ok: true })
      expect(env.saved().prompt).toBe('during restart')
      env.selectA()
      release.resolve()
      expect(await Promise.all([first, second, joined])).toMatchObject([moved, moved, moved])
      expect(env.launches()).toBe(1)
      expect(env.boundPtyId()).toBe('pty-new')
      expect(env.spawned).toMatchObject({
        codexHome: env.homeB,
        command: expect.stringContaining(THREAD_ID),
        afterOldExit: true
      })
      expect(telemetry).toHaveBeenCalledTimes(1)
      expect(telemetry).toHaveBeenCalledWith('codex_restart_result', { result: 'moved' })
    }
  )

  it('keeps /review running without a recorded Windows home even with a held writer lock', async () => {
    const env = await switchingPane(true)
    await prepareParentPath(env, '/review')
    recordCodexPaneAccount(OLD_PTY, { selectionKey: 'host', accountId: 'acc-a' })
    vi.spyOn(writerLocks, 'startCodexThreadLockProbe').mockResolvedValue({ answer: 'held' })
    expect(await env.applyRestart()).toMatchObject(keptReply)
    expect([env.stoppedAndWaited, env.launches()]).toEqual([[], 0])
  })

  it.each(['stale', 'changed conversation', 'idle', 'automatic'])(
    'keeps the terminal for both presses on %s refusal',
    async (reason) => {
      const env = await switchingPane(false)
      const telemetry = events()
      vi.spyOn(writerLocks, 'startCodexThreadLockProbe').mockImplementation(async () => {
        if (reason === 'changed conversation') {
          env.saved().providerSession.id = '00000000-0000-4000-8000-000000000787'
          return { answer: 'held' }
        }
        if (reason === 'stale') {
          env.selectA()
          return { answer: 'held' }
        }
        return { answer: reason === 'automatic' ? 'unknown' : 'idle' }
      })
      const automatic = reason === 'automatic' && moveAutomatically(env)
      expect(await Promise.all([env.applyRestart(), env.applyRestart()])).toMatchObject([
        keptReply,
        keptReply
      ])
      expect(env.boundPtyId()).toBe(OLD_PTY)
      expect([env.killed, env.stoppedAndWaited, env.launches()]).toEqual([[], [], 0])
      if (automatic) {
        expect(await automatic).toMatchObject({ ok: false })
        expect(telemetry).not.toHaveBeenCalled()
      } else {
        expect(telemetry).toHaveBeenCalledTimes(1)
        expect(telemetry).toHaveBeenCalledWith('codex_restart_result', {
          result: reason === 'idle' ? 'account_preparation_failed' : 'busy'
        })
      }
    }
  )

  it.each([false, true])(
    'reports the previous account after stop, joining automatic move %s',
    async (joining) => {
      const env = await switchingPane(false)
      const telemetry = events()
      vi.spyOn(writerLocks, 'startCodexThreadLockProbe').mockResolvedValue({ answer: 'held' })
      const move = joining && moveAutomatically(env)
      expect(await env.applyRestart()).toMatchObject({
        ok: true,
        result: { keptOldAccount: true, ptyId: 'pty-new' }
      })
      expect(env.spawned.codexHome).toBe(env.homeA)
      if (move) {
        expect(await move).toMatchObject({ ok: true, keptOldAccount: true, ptyId: 'pty-new' })
        expect(telemetry).not.toHaveBeenCalled()
      } else {
        expect(telemetry).toHaveBeenCalledWith('codex_restart_result', {
          result: 'kept_old_account'
        })
      }
    }
  )

  it('leaves the owner running when the account lookup stalls', async () => {
    const env = await switchingPane(false)
    vi.useFakeTimers()
    vi.spyOn(codexRestartRuntime, 'readCodexRestartOwner').mockReturnValue(new Promise(() => {}))
    const reply = env.applyRestart()
    await vi.advanceTimersByTimeAsync(6000)
    expect(await reply).toMatchObject(keptReply)
    expect(env.boundPtyId()).toBe(OLD_PTY)
  })

  it.each([
    ['linux', 'claude'],
    ['darwin', 'claude'],
    ['win32', 'claude']
  ] as const)('allows the usual layout stop during %s %s preflight', async (platform, agent) => {
    const env = await switchingPane(false)
    Object.defineProperty(process, 'platform', { value: platform })
    const move = env.runtime.parts.restarts.restartAgentPaneInPlace(
      OLD_PTY,
      { agent, providerSession: env.saved().providerSession },
      () => false
    )
    expect(env.runtime.parts.stops.stopLayoutCommandTerminals(env.restartCommand, [OLD_PTY])).toBe(
      true
    )
    expect(env.killed).toEqual([OLD_PTY])
    await move
  })
})
