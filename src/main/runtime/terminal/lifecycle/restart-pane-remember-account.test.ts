import '../../../daemon/pty-subprocess/testing/mock-descendant-sweep'
import { shutdownProviderAndDetectExit } from '../../../ipc/pty/provider/shutdown-detect'
import { installPtyRuntimeController } from '../../../ipc/pty/runtime/controller'
import { applyCommandToSession } from '../../../persistence/terminal-topology/pane-admission/terminal-pane-admission'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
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
  codexSpawnDeps
} from './restart-pane-selected-account.test-fixture'

const TAB_ID = 'tab_codex_restart'
const LEAF_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const PANE_KEY = `${TAB_ID}:${LEAF_ID}`
const OLD_PTY = 'pty-old'
const realPlatform = process.platform

// The selected home's index recovery reads its state DB on the foreign SQLite reader worker.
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
  paneAccountRegistryInternals.resetCache()
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  await rm(dataDir, { recursive: true, force: true })
})

async function setupPlatformPane(
  platform: 'linux' | 'darwin' | 'win32',
  automaticAccountSwitching: boolean,
  winLockAfterStop: 'idle' | 'held' = 'idle'
) {
  if (platform === 'win32') {
    vi.spyOn(recordedOs, 'agentSessionRecordedOnAnotherOs').mockReturnValue(false)
    vi.spyOn(recordedOs, 'sessionPathUnopenableOnHost').mockReturnValue(false)
    vi.spyOn(wslEnv, 'isWslCodexHomeForHost').mockReturnValue(false)
    paneAccountRegistryInternals.resetCache()
    vi.spyOn(writerLocks, 'startCodexThreadLockProbe')
      .mockResolvedValueOnce({ answer: 'held' })
      .mockResolvedValueOnce({ answer: winLockAfterStop })
  }
  const repoPath = join(dataDir, 'repo')
  await mkdir(repoPath, { recursive: true })
  const folder = storeFolderWorkspace({ id: 'ws', projectGroupId: 'group', folderPath: repoPath })
  const worktreeId = 'folder:ws'
  const { homeA, homeB, rolloutPathA } = await codexAccountHomes(dataDir, repoPath, true)
  const settings: GlobalSettings = {
    ...getDefaultSettings(dataDir),
    automaticAccountSwitching,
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
          sessionSnapshots: { setWorkspaceSession: (next) => (session = next) },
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
  const spawnDeps = codexSpawnDeps(settings, homeA, homeB)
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
  runtime.setPtyController({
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
      const ctx = createRuntimePtySpawnState(spawnDeps, {
        ...spawnArgs,
        persistHostSessionBinding: false
      })
      await prepareRuntimePtySpawn(
        ctx,
        codexRestartRuntime.takeRuntimeCodexAccountRestart(ptySpawnPaneFromIds(spawnArgs)?.paneKey)
      )
      spawned.codexHome = ctx.selectedCodexHomePath
      spawned.command = ctx.launchCommand
      bindPane('pty-new')
      runtime.parts.registry.registerPty('pty-new', worktreeId, null, {
        tabId: TAB_ID,
        leafId: LEAF_ID,
        incarnationId: 'inc-new'
      })
      return { id: 'pty-new' }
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
    homeA,
    homeB,
    spawned,
    launches: () => launches,
    stoppedAndWaited,
    settings,
    selectA: () => {
      settings.activeCodexManagedAccountId = 'acc-a'
      settings.activeCodexManagedAccountIdsByRuntime = { host: 'acc-a', wsl: {} }
    },
    bindPane,
    closeTab: () => {
      session = {
        ...session,
        tabsByWorktree: { [worktreeId]: [] },
        terminalLayoutsByTabId: {},
        sleepingAgentSessionsByPaneKey: {}
      }
    },
    saved: () => session.sleepingAgentSessionsByPaneKey?.[PANE_KEY],
    boundPtyId: () => session.terminalLayoutsByTabId[TAB_ID]?.ptyIdsByLeafId?.[LEAF_ID],
    ensureStarted: () => runtime.parts.restoredPanes.ensureRestoredPaneStarted(pane),
    applyRestart: () =>
      runtime.parts.layout.splitWorkspaces.applyClient(restartCommand, undefined, undefined)
  }
}

async function failFirstStart(
  env: Awaited<ReturnType<typeof setupPlatformPane>>,
  beforeThrow?: () => void
) {
  const controller = env.runtime.parts.ptyHost.ptyController!
  const spawn = controller.spawn!
  controller.spawn = async () => {
    beforeThrow?.()
    throw new Error('spawn failed')
  }
  const first = await env.applyRestart()
  controller.spawn = spawn
  expect(first).toMatchObject({ ok: false, code: CODEX_WINDOWS_RESTART_UNAVAILABLE })
  expect(env.stoppedAndWaited).toEqual([OLD_PTY])
}

describe('remembering the prepared Codex account after a failed Restart', () => {
  const platforms =
    realPlatform === 'win32' ? (['win32'] as const) : (['linux', 'darwin', 'win32'] as const)

  for (const platform of platforms) {
    it.each(['open', 'restart'] as const)(
      `uses account B when automatic switching is off and the user tries %s after a failed start (${platform})`,
      async (action) => {
        const env = await setupPlatformPane(platform, false)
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

    it.each(['closed', 'replaced'] as const)(
      `saves nothing when the pane is %s during a failed start (${platform})`,
      async (change) => {
        const env = await setupPlatformPane(platform, false)
        const initialPath = env.saved()!.providerSession.transcriptPath!
        await failFirstStart(env, () => {
          if (change === 'closed') {
            env.closeTab()
          } else {
            env.bindPane('pty-other')
          }
        })
        if (change === 'closed') {
          expect(env.saved()).toBeUndefined()
          expect(env.boundPtyId()).toBeUndefined()
        } else {
          expect(env.boundPtyId()).toBe('pty-other')
          expect(env.saved()?.origin).toBe('live')
          expect(env.saved()?.providerSession.transcriptPath).toBe(initialPath)
        }
      }
    )

    it(`leaves the saved path on the old account when kept on the old account (${platform})`, async () => {
      const env = await setupPlatformPane(platform, false, 'held')
      const initialPath = env.saved()!.providerSession.transcriptPath!
      if (platform !== 'win32') {
        const controller = env.runtime.parts.ptyHost.ptyController!
        const stop = controller.stopAndWait!
        controller.stopAndWait = async (id) => {
          env.settings.codexShareHistoryAcrossAccounts = false
          return stop(id)
        }
      }
      await failFirstStart(env)
      expect(env.saved()?.providerSession.transcriptPath).toBe(initialPath)
      await env.ensureStarted()
      expect(env.launches()).toBe(1)
      expect(env.spawned.codexHome).toBe(env.homeA)
      expect(env.spawned.command).toContain(THREAD_ID)
    })

    it.each(['open', 'restart', 'selectA'] as const)(
      `keeps automatic-switching-on behavior after a failed start (%s, ${platform})`,
      async (action) => {
        const env = await setupPlatformPane(platform, true)
        await failFirstStart(env)
        if (action === 'selectA') {
          env.selectA()
          await env.ensureStarted()
          expect(env.spawned.codexHome).toBe(env.homeA)
        } else if (action === 'open') {
          await env.ensureStarted()
          expect(env.spawned.codexHome).toBe(env.homeB)
        } else {
          expect(await env.applyRestart()).toMatchObject({ ok: true })
          expect(env.spawned.codexHome).toBe(env.homeB)
        }
        expect(env.launches()).toBe(1)
        expect(env.spawned.command).toContain(THREAD_ID)
      }
    )
  }
})
