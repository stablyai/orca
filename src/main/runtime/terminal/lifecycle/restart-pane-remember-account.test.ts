import '../../../daemon/pty-subprocess/testing/mock-descendant-sweep'
import { shutdownProviderAndDetectExit } from '../../../ipc/pty/provider/shutdown-detect'
import { installPtyRuntimeController } from '../../../ipc/pty/runtime/controller'
import { applyCommandToSession } from '../../../persistence/terminal-topology/pane-admission/terminal-pane-admission'
import { mkdir, mkdtemp, rename, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as recordedOs from '#shared/agent-launch/startup/agent-resume-recorded-os'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { LAYOUT_CACHE_ORACLE_ENV } from '#shared/workspace-layout/layout-cache-oracle-diff'
import { getDefaultSettings, getDefaultWorkspaceSession } from '#shared/orca-profiles/constants'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import type { WorkspaceSessionState } from '#shared/workspace-session/workspace-session-state-types'
import {
  _internals as paneAccountRegistryInternals,
  recordCodexPaneAccount
} from '../../../codex/configuration/homes/codex-pane-account-registry'
import * as writerLocks from '../../../codex/history/shared-store/codex-thread-writer-locks'
import { CODEX_WINDOWS_RESTART_UNAVAILABLE } from '../../../pty/host-env/codex-resume'
import * as codexRestartRuntime from '../../../pty/host-env/codex-restart-runtime'
import { paneAgentIdentity } from '../../../agent-hooks/server/panes/pane-agent-identity'
import * as wslEnv from '../../../pty/shell-startup/codex-home-wsl-env'
import { ptySpawnPaneFromIds } from '../../../pty/host-env/spawn-pane-env'
import { ptyIncarnationById, setPtyOwnership } from '../../../providers/pty/ownership-state'
import { commitRuntimePtySpawn } from '../../../ipc/pty/runtime/spawn-commit'
import { prepareRuntimePtySpawn } from '../../../ipc/pty/runtime/spawn-preflight'
import { createRuntimePtySpawnState } from '../../../ipc/pty/runtime/spawn-state'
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
  THREAD_ID,
  codexAccountHomes,
  codexSpawnDeps,
  prepareParentPath,
  recoveryHome
} from './restart-pane-selected-account.test-fixture'

const TAB_ID = 'tab_codex_restart'
const LEAF_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const PANE_KEY = `${TAB_ID}:${LEAF_ID}`
const OLD_PTY = 'pty-old'
const realPlatform = process.platform

// The selected home's index recovery reads its state DB on the foreign SQLite reader worker.
// No Codex CLI here, so an archived thread cannot be restored first.
vi.mock(import('../../../codex/history/archive/codex-thread-command'), () => ({
  runCodexThreadCommand: async () => false
}))
vi.mock(
  import('../../../codex/history/index/codex-state-db-backfill-recovery'),
  async (original) => ({
    ...(await original()),
    ensureCodexStateDbBackfillRecoveryStarted: async () => {}
  })
)

let dataDir = ''

beforeEach(async () => {
  vi.stubEnv(LAYOUT_CACHE_ORACLE_ENV, '1')
  dataDir = await mkdtemp(join(tmpdir(), 'orca-restart-remember-'))
  vi.stubEnv('ORCA_USER_DATA_PATH', dataDir)
  vi.stubEnv('HOME', join(dataDir, 'home'))
  vi.stubEnv('USERPROFILE', join(dataDir, 'home'))
})

afterEach(async () => {
  Object.defineProperty(process, 'platform', { configurable: true, value: realPlatform })
  ptyIncarnationById.delete(OLD_PTY)
  ptyIncarnationById.delete('pty-new')
  ptyIncarnationById.delete('pty-reopened')
  paneAccountRegistryInternals.resetCache()
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  await rm(dataDir, { recursive: true, force: true })
})

async function setupPlatformPane(
  platform: 'linux' | 'darwin' | 'win32',
  disableSharingAfterPrep = false,
  beforeCommit?: (ctx: ReturnType<typeof createRuntimePtySpawnState>) => void
) {
  if (platform === 'win32') {
    vi.spyOn(recordedOs, 'agentSessionRecordedOnAnotherOs').mockReturnValue(false)
    vi.spyOn(recordedOs, 'sessionPathUnopenableOnHost').mockReturnValue(false)
    vi.spyOn(wslEnv, 'isWslCodexHomeForHost').mockReturnValue(false)
    paneAccountRegistryInternals.resetCache()
    vi.spyOn(writerLocks, 'startCodexThreadLockProbe')
      .mockResolvedValueOnce({ answer: 'held' })
      .mockResolvedValueOnce({ answer: 'idle' })
  }
  const repoPath = join(dataDir, 'repo')
  await mkdir(repoPath, { recursive: true })
  const folder = storeFolderWorkspace({ id: 'ws', projectGroupId: 'group', folderPath: repoPath })
  const worktreeId = 'folder:ws'
  const { homeA, homeB, rolloutPathA } = await codexAccountHomes(dataDir, repoPath, true)
  const settings: GlobalSettings = {
    ...getDefaultSettings(dataDir),
    automaticAccountSwitching: false,
    codexShareHistoryAcrossAccounts: true,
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
  }
  let session: WorkspaceSessionState = {
    ...getDefaultWorkspaceSession(),
    tabsByWorktree: {
      [worktreeId]: [
        {
          id: TAB_ID,
          ptyId: OLD_PTY,
          worktreeId,
          title: 'Codex',
          customTitle: null,
          color: null,
          sortOrder: 0,
          createdAt: 1,
          launchAgent: 'codex'
        }
      ]
    },
    terminalLayoutsByTabId: {
      [TAB_ID]: {
        root: { type: 'leaf', leafId: LEAF_ID },
        activeLeafId: LEAF_ID,
        expandedLeafId: null,
        ptyIdsByLeafId: { [LEAF_ID]: OLD_PTY }
      }
    },
    sleepingAgentSessionsByPaneKey: {
      [PANE_KEY]: {
        worktreeId,
        tabId: TAB_ID,
        paneKey: PANE_KEY,
        agent: 'codex',
        origin: 'live',
        prompt: '',
        state: 'done',
        capturedAt: 1,
        updatedAt: 1,
        providerSession: { key: 'session_id', id: THREAD_ID, transcriptPath: rolloutPathA }
      }
    }
  }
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
          sessionSnapshots: {
            setWorkspaceSession: (next) => (session = next),
            editSleepingAgentSession: (key, edit) => {
              const previous = session
              const saved = session.sleepingAgentSessionsByPaneKey?.[key]
              const next = saved && edit(saved)
              if (!next) {
                return null
              }
              session = { ...session, sleepingAgentSessionsByPaneKey: { [key]: next } }
              return () => {
                session = previous
              }
            }
          },
          ptyBindings: { persistPtyBinding: async () => true }
        },
        getSettings: () => settings,
        getAllWorktreeMeta: () => ({})
      })
    )
  )
  const pane: RestoredPane = { worktreeId, tabId: TAB_ID, leafId: LEAF_ID }
  store.applyLayoutCommand = async (command, _hosts, run) => {
    const change = applyCommandToSession('local', session, command, undefined, run?.live)
    if (change.session) {
      session = change.session
    }
    if (change.effects && change.value.ok) {
      run?.onEffects?.(change.effects, change.value.result)
    }
    if (command.type === 'restartPane') {
      await runtime.parts.restoredPanes.settledPaneStart(pane)
    }
    return change.value
  }
  const baseSpawnDeps = codexSpawnDeps(settings, homeA, homeB)
  const spawnDeps = disableSharingAfterPrep
    ? {
        ...baseSpawnDeps,
        prepareCodexResumeHome: (
          args: Parameters<typeof baseSpawnDeps.prepareCodexResumeHome>[0]
        ) => {
          const prepared = baseSpawnDeps.prepareCodexResumeHome(args)
          return (
            prepared && {
              ...prepared,
              preparation: prepared.preparation.then((resolved) => {
                settings.codexShareHistoryAcrossAccounts = false
                return resolved
              })
            }
          )
        }
      }
    : baseSpawnDeps
  const spawned: { codexHome?: string | null; command?: string } = {}
  let launches = 0
  const stoppedAndWaited: string[] = []
  const runtime = new OrcaRuntimeService(store, undefined, {
    getAgentProviderSessionRowsForPane: () => [],
    getPaneAgentIdentity: (paneKey, saved) =>
      paneAgentIdentity({ paneKey, worktreeId, savedRecord: saved ?? undefined })
  })
  runtime.parts.registry.registerPty(OLD_PTY, worktreeId, null, {
    tabId: TAB_ID,
    leafId: LEAF_ID,
    incarnationId: 'inc-old'
  })
  setPtyOwnership(OLD_PTY, LOCAL_EXECUTION_HOST_ID)
  ptyIncarnationById.set(OLD_PTY, 'inc-old')
  recordCodexPaneAccount(OLD_PTY, {
    selectionKey: 'host',
    accountId: 'acc-a',
    homeRoute: 'account-home'
  })
  installPtyRuntimeController({ ...spawnDeps, runtime, shutdownProviderAndDetectExit })
  const controller = runtime.parts.ptyHost.ptyController!
  runtime.parts.ptyHost.setPtyController({
    write: () => true,
    kill: () => true,
    getForegroundProcess: async () => 'codex',
    prepareCodexAccountRestart: controller.prepareCodexAccountRestart,
    stopAndWait: async (ptyId) => {
      stoppedAndWaited.push(ptyId)
      await runtime.parts.exits.onPtyExit(ptyId, 0, 'inc-old', { hostExitConfirmed: true })
      return true
    },
    spawn: async (spawnArgs) => {
      launches++
      const ctx = createRuntimePtySpawnState(
        { ...spawnDeps, runtime },
        {
          ...spawnArgs,
          persistHostSessionBinding: false
        }
      )
      await prepareRuntimePtySpawn(
        ctx,
        codexRestartRuntime.takeRuntimeCodexAccountRestart(ptySpawnPaneFromIds(spawnArgs)?.paneKey)
      )
      spawned.codexHome = ctx.selectedCodexHomePath
      spawned.command = ctx.launchCommand
      const id = launches === 1 ? 'pty-new' : 'pty-reopened'
      bindPane(id)
      ctx.result = { id, incarnationId: 'inc-new' }
      ctx.metadataLeafId = LEAF_ID
      ctx.env = { ...ctx.env, ORCA_PANE_KEY: PANE_KEY }
      ctx.codexHomeLaunchStartedAt = new Date(2)
      beforeCommit?.(ctx)
      await commitRuntimePtySpawn(ctx)
      return { id }
    }
  })
  Object.defineProperty(process, 'platform', { configurable: true, value: platform })
  const restartCommand: WindowLayoutCommand = {
    type: 'restartPane',
    workspace: worktreeId,
    tabId: TAB_ID,
    paneKey: PANE_KEY
  }
  return {
    runtime,
    settings,
    homeA,
    homeB,
    spawned,
    openAndRestoreSnapshot: async () => {
      const slept = session
      await runtime.parts.restoredPanes.ensureRestoredPaneStarted(pane)
      runtime.parts.restoredPanes.paneStarter().forget('pty-new')
      session = slept
    },
    exit: () => runtime.parts.exits.onPtyExit('pty-new', 1, 'inc-new', { hostExitConfirmed: true }),
    reopen: async () => {
      bindPane(null)
      return runtime.parts.restoredPanes.ensureRestoredPaneStarted(pane, { byLayoutCommand: true })
    },
    launches: () => launches,
    stoppedAndWaited,
    saved: () => session.sleepingAgentSessionsByPaneKey![PANE_KEY]!,
    ensureStarted: () => runtime.parts.restoredPanes.ensureRestoredPaneStarted(pane),
    applyRestart: () =>
      runtime.parts.layout.splitWorkspaces.applyClient(restartCommand, undefined, undefined)
  }
}

async function failFirstStart(env: Awaited<ReturnType<typeof setupPlatformPane>>) {
  const controller = env.runtime.parts.ptyHost.ptyController!
  const spawn = controller.spawn!
  controller.spawn = async () => {
    throw new Error('spawn failed')
  }
  const first = await env.applyRestart()
  controller.spawn = spawn
  expect(first).toMatchObject({ ok: false, code: CODEX_WINDOWS_RESTART_UNAVAILABLE })
  expect(env.stoppedAndWaited).toEqual([OLD_PTY])
}

it.each(['before', 'after'] as const)(
  'reopens on B after exit %s the launch record edit and before a message',
  async (exit) => {
    const gate = Promise.withResolvers<void>()
    const env = await setupPlatformPane(realPlatform === 'win32' ? 'win32' : 'linux', false, () => {
      void env.runtime.parts.resume.inResumeRecordOrder(() => gate.promise)
    })
    expect(await env.applyRestart()).toMatchObject({ ok: true })
    expect(env.spawned.codexHome).toBe(env.homeB)
    if (exit === 'before') {
      await env.exit()
    }
    gate.resolve()
    await env.runtime.parts.resume.readSavedResumeSource('folder:ws', PANE_KEY)
    if (exit === 'after') {
      await env.exit()
    }
    await env.reopen()
    expect(env.launches()).toBe(2)
    expect(env.spawned.codexHome).toBe(env.homeB)
    expect(env.spawned.command).toContain(THREAD_ID)
  }
)

it.each([
  'reattach',
  'dropped',
  'ID only',
  'pathless record',
  'unverified',
  'foreign home',
  'unchanged',
  'other thread'
] as const)('leaves the saved record untouched for a %s resume', async (mode) => {
  const env = await setupPlatformPane(
    realPlatform === 'win32' ? 'win32' : 'linux',
    false,
    (ctx) => {
      const launch = ctx.codexResumeLaunch!
      const provider = launch.providerSession!
      if (mode === 'reattach') {
        ctx.result.isReattach = true
      } else if (mode === 'dropped') {
        ctx.codexResumeArgvDropped = true
      } else if (mode === 'ID only') {
        launch.providerSession = { ...provider, transcriptPath: undefined }
      } else if (mode === 'pathless record') {
        delete original.providerSession.transcriptPath
      } else if (mode === 'unverified') {
        launch.codexResumeHome = null
      } else if (mode === 'foreign home') {
        ctx.isDaemonHostSpawn = true
        ctx.spawnOptions.env = { CODEX_HOME: join(dataDir, 'foreign') }
      } else if (mode === 'unchanged') {
        launch.providerSession = original.providerSession
        launch.codexResumeHome!.transcriptPath = original.providerSession.transcriptPath
      } else {
        launch.providerSession = { ...provider, id: 'another' }
      }
    }
  )
  const original = env.saved()
  expect(await env.applyRestart()).toMatchObject({ ok: true })
  expect(env.launches()).toBe(1)
  expect(await env.runtime.parts.resume.readSavedResumeSource('folder:ws', PANE_KEY)).toBe(original)
})

describe('remembering the prepared Codex account after a failed Restart', () => {
  const platforms =
    realPlatform === 'win32' ? (['win32'] as const) : (['linux', 'darwin', 'win32'] as const)

  for (const platform of platforms) {
    it.each(['open', 'restart'] as const)(
      `uses account B when automatic switching is off and the user tries %s after a failed start (${platform})`,
      async (action) => {
        const env = await setupPlatformPane(platform)
        const initialPath = env.saved()!.providerSession.transcriptPath!
        await failFirstStart(env)
        const savedAfterFail = env.saved()?.providerSession.transcriptPath
        if (action === 'open') {
          await env.ensureStarted()
        } else {
          expect(await env.applyRestart()).toMatchObject({ ok: true })
        }
        expect(env.launches()).toBe(1)
        expect(env.spawned.codexHome).toBe(env.homeB)
        expect(env.spawned.command).toContain(THREAD_ID)
        expect(savedAfterFail).toBe(
          join(env.homeB, 'sessions', '2026', '12', '16', basename(initialPath))
        )
      }
    )
  }

  it('keeps the saved /review path when a Windows lock prevents switching accounts', async () => {
    const env = await setupPlatformPane('win32')
    vi.mocked(writerLocks.startCodexThreadLockProbe)
      .mockReset()
      .mockResolvedValue({ answer: 'held' })
    const parent = env.saved().providerSession.transcriptPath!
    const archive = join(env.homeB, 'archived_sessions')
    await mkdir(archive)
    await rename(parent, join(archive, basename(parent)))
    await prepareParentPath(env, '/review')
    const child = env.saved().providerSession.transcriptPath
    await failFirstStart(env)
    expect(env.saved().providerSession.transcriptPath).toBe(child)
  })

  const posix = it.skipIf(realPlatform === 'win32')
  posix.each(['pathless', '/review'])('remembers the parent found by ID (%s)', async (mode) => {
    const env = await setupPlatformPane('linux')
    const name = basename(env.saved().providerSession.transcriptPath!)
    await prepareParentPath(env, mode)
    await failFirstStart(env)
    expect(env.saved().providerSession.transcriptPath).toBe(
      join(env.homeB, 'sessions', '2026', '12', '16', name)
    )
    await env.ensureStarted()
    expect(env.spawned.codexHome).toBe(env.homeB)
    expect(env.spawned.command).toContain(THREAD_ID)
  })

  posix(
    'after Restart fails, opens the same thread on B before and after unarchiving',
    async () => {
      const env = await setupPlatformPane('linux')
      const path = env.saved().providerSession.transcriptPath!
      const archive = join(env.homeA, 'archived_sessions')
      await mkdir(archive)
      await rename(path, join(archive, basename(path)))
      await failFirstStart(env)
      const live = join(env.homeB, 'sessions', '2026', '12', '16', basename(path))
      expect(env.saved().providerSession.transcriptPath).toBe(live)
      await env.openAndRestoreSnapshot()
      expect(env.spawned.codexHome).toBe(env.homeB)
      expect(env.spawned.command).toContain(THREAD_ID)

      await rename(join(env.homeB, 'archived_sessions', basename(path)), live)
      await env.ensureStarted()
      expect(env.launches()).toBe(2)
      expect(env.spawned.codexHome).toBe(env.homeB)
      expect(env.spawned.command).toContain(THREAD_ID)
    }
  )

  posix.each(['known', 'spent'])(
    'remembers the recovery home when B hits its limit during stop (A %s)',
    async (owner) => {
      const env = await setupPlatformPane('linux')
      env.settings.automaticAccountSwitching = true
      const name = basename(env.saved().providerSession.transcriptPath!)
      await prepareParentPath(env, 'pathless')
      const home = await recoveryHome(dataDir, env.settings, OLD_PTY, owner, env.homeA)
      const controller = env.runtime.parts.ptyHost.ptyController!
      const stop = controller.stopAndWait!
      controller.stopAndWait = async (id) => {
        env.settings.accountCooldowns = {
          codex: { ...env.settings.accountCooldowns?.codex, 'acc-b': Number.MAX_SAFE_INTEGER }
        }
        return stop(id)
      }
      await failFirstStart(env)
      expect(env.saved().providerSession.transcriptPath).toBe(
        join(home, 'sessions', '2026', '12', '16', name)
      )
    }
  )

  it('keeps the old account path when history sharing turns off before arming', async () => {
    const env = await setupPlatformPane(platforms[0], true)
    const initialPath = env.saved()!.providerSession.transcriptPath!
    await failFirstStart(env)
    expect(env.saved()?.providerSession.transcriptPath).toBe(initialPath)
    await env.ensureStarted()
    expect(env.launches()).toBe(1)
    expect(env.spawned.codexHome).toBe(env.homeA)
    expect(env.spawned.command).toContain(THREAD_ID)
  })
})
