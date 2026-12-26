import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type * as AgentResumeRecordedOs from '#shared/agent-launch/startup/agent-resume-recorded-os'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { LAYOUT_CACHE_ORACLE_ENV } from '../../../../shared/workspace-layout/layout-cache-oracle-diff'
import {
  getDefaultSettings,
  getDefaultWorkspaceSession
} from '../../../../shared/orca-profiles/constants'
import type { AgentStatusIpcPayload } from '../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import {
  _internals as paneAccountRegistryInternals,
  recordCodexPaneAccount
} from '../../../codex/configuration/homes/codex-pane-account-registry'
import { createCodexSessionResumeLaunchPreparation } from '../../../codex/history/resume/codex-session-resume-launch-preparation'
import * as writerLocks from '../../../codex/history/shared-store/codex-thread-writer-locks'
import {
  CODEX_WINDOWS_RESTART_KEPT_RUNNING,
  noCodexResumeLaunch,
  prepareCodexResumeHome,
  reconcileSharedRuntimeResumeHome,
  resolveCodexResumeLaunch
} from '../../../pty/host-env/codex-resume'
import * as codexRestartRuntime from '../../../pty/host-env/codex-restart-runtime'
import {
  armRuntimeCodexAccountRestart,
  prepareWindowsCodexAccountRestart,
  takeRuntimeCodexAccountRestart
} from '../../../pty/host-env/codex-restart-runtime'
import type * as CodexHomeWslEnv from '../../../pty/shell-startup/codex-home-wsl-env'
import { ptySpawnPaneFromIds } from '../../../pty/host-env/spawn-pane-env'
import { ptyIncarnationById, setPtyOwnership } from '../../../providers/pty/ownership-state'
import { prepareRuntimePtySpawn } from '../../../ipc/pty/runtime/spawn-preflight'
import { makeRuntimePtySpawnTestDeps } from '../../../ipc/pty/runtime/spawn-preflight-test-deps-fixture'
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
import type { LayoutCommandRunOptions, WindowLayoutCommand } from '../layout/runtime-layout-apply'
import type { RestoredPane, StartedPty } from '../recovery/restored-pane-start'

const TAB_ID = 'tab_codex_restart'
const LEAF_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const PANE_KEY = `${TAB_ID}:${LEAF_ID}`
const THREAD_ID = '00000000-0000-4000-8000-000000000786'
const OLD_PTY = 'pty-old'

const platformState = vi.hoisted(() => ({ fixtureRoot: '' }))
const isWindowsFixturePath = (value: string | undefined): boolean =>
  Boolean(value && platformState.fixtureRoot && value.startsWith(platformState.fixtureRoot))

vi.mock(import('../../../pty/shell-startup/codex-home-wsl-env'), async (importOriginal) => {
  const actual = await importOriginal<typeof CodexHomeWslEnv>()
  return {
    ...actual,
    isWslCodexHomeForHost: (...args: Parameters<typeof actual.isWslCodexHomeForHost>) =>
      isWindowsFixturePath(args[0]) ? false : actual.isWslCodexHomeForHost(...args)
  }
})

vi.mock(import('#shared/agent-launch/startup/agent-resume-recorded-os'), async (importOriginal) => {
  const actual = await importOriginal<typeof AgentResumeRecordedOs>()
  return {
    ...actual,
    agentSessionRecordedOnAnotherOs: (
      ...args: Parameters<typeof actual.agentSessionRecordedOnAnotherOs>
    ) =>
      isWindowsFixturePath(args[0].cwd) || isWindowsFixturePath(args[0].transcriptPath)
        ? false
        : actual.agentSessionRecordedOnAnotherOs(...args),
    sessionPathUnopenableOnHost: (...args: Parameters<typeof actual.sessionPathUnopenableOnHost>) =>
      isWindowsFixturePath(args[0]) ? false : actual.sessionPathUnopenableOnHost(...args)
  }
})

// The selected home's index recovery reads its state DB on the foreign SQLite reader worker.
vi.mock(
  import('../../../codex/history/index/codex-state-db-backfill-recovery'),
  async (original) => ({
    ...(await original()),
    ensureCodexStateDbBackfillRecoveryStarted: async () => {}
  })
)

/** Main's side of a layout command, as the layout writer runs it. */
class LayoutCommandRunProbe extends OrcaRuntimeService {
  commandRun(command: WindowLayoutCommand): LayoutCommandRunOptions | undefined {
    return this.parts.layout['commandWrites']['runs'].runFor(command)
  }

  startPane(command: WindowLayoutCommand, pane: RestoredPane): Promise<StartedPty | null> {
    return this.parts.restoredPanes.startLayoutCommandPane(command, pane)
  }
}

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
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  await rm(dataDir, { recursive: true, force: true })
})

function codexSpawnDeps(settings: GlobalSettings, homeA: string, homeB: string) {
  const { prepareCodexSessionResumeForLaunch } = createCodexSessionResumeLaunchPreparation({
    getSettings: () => settings,
    getRuntimeHome: () => ({
      getHostCodexHomePathsForSessionDiscovery: () => [homeA, homeB],
      getRetainedHostCodexHookHomePaths: () => [homeA],
      isHostSystemDefaultRealHomeSelected: () => false,
      prepareAccountHistoryForPinnedHome: async () => {},
      resolveSelectedHostAccountCodexHomePathForResume: () => homeB
    })
  })
  return {
    ...makeRuntimePtySpawnTestDeps(),
    getSettings: () => settings,
    getSelectedCodexHomePath: () => homeB,
    prepareCodexResumeHome: (args: Parameters<typeof prepareCodexResumeHome>[1]) =>
      prepareCodexResumeHome(prepareCodexSessionResumeForLaunch, args),
    resolveCodexResumeLaunch,
    noCodexResumeLaunch,
    reconcileSharedRuntimeResumeHome
  }
}

function savedPaneIdentity(
  paneKey: string,
  saved:
    | NonNullable<WorkspaceSessionState['sleepingAgentSessionsByPaneKey']>[string]
    | null
    | undefined
) {
  return saved
    ? {
        status: {
          paneKey,
          tabId: saved.tabId,
          worktreeId: saved.worktreeId,
          connectionId: saved.connectionId ?? null,
          receivedAt: saved.updatedAt,
          stateStartedAt: saved.updatedAt,
          providerSession: saved.providerSession,
          state: saved.state,
          prompt: saved.prompt,
          agentType: saved.agent
        },
        ended: false
      }
    : null
}

/** Codex homes A and B share one sessions dir; the pane runs a thread from A while B is selected. */
async function codexAccountHomes(repoPath: string) {
  const sharedSessions = join(dataDir, 'shared-sessions')
  const homeA = join(dataDir, 'codex-account-a')
  const homeB = join(dataDir, 'codex-account-b')
  const rolloutName = `rollout-2026-12-16T00-00-00-${THREAD_ID}.jsonl`
  const linkType = process.platform === 'win32' ? 'junction' : 'dir'
  await mkdir(join(sharedSessions, '2026', '12', '16'), { recursive: true })
  await mkdir(homeA)
  await mkdir(homeB)
  await symlink(sharedSessions, join(homeA, 'sessions'), linkType)
  await symlink(sharedSessions, join(homeB, 'sessions'), linkType)
  await writeFile(
    join(sharedSessions, '2026', '12', '16', rolloutName),
    `${JSON.stringify({ type: 'session_meta', payload: { id: THREAD_ID, cwd: repoPath } })}\n`
  )
  return { homeA, homeB, rolloutPathA: join(homeA, 'sessions', '2026', '12', '16', rolloutName) }
}

/** A running Codex pane after a manual switch from A to B; its spawns run the real preflight. */
async function runningCodexPane(
  shareHistoryAcrossAccounts: boolean,
  agent: 'codex' | null = 'codex',
  options?: {
    hookOnly?: boolean
    plainShellTab?: boolean
    hookAgent?: 'codex' | 'claude'
    endedHookRow?: boolean
  }
) {
  const repoPath = join(dataDir, 'repo')
  await mkdir(repoPath)
  const worktreeId = `repo::${repoPath}`
  const repo = {
    id: 'repo',
    path: repoPath,
    displayName: 'repo',
    badgeColor: 'blue',
    addedAt: 1,
    kind: 'folder' as const
  }
  const { homeA, homeB, rolloutPathA } = await codexAccountHomes(repoPath)
  const settings: GlobalSettings = {
    ...getDefaultSettings(dataDir),
    automaticAccountSwitching: false,
    codexShareHistoryAcrossAccounts: shareHistoryAcrossAccounts
  }
  const hookRows = new Map<string, AgentStatusIpcPayload[]>()
  if (options?.hookOnly || options?.endedHookRow) {
    const hookAgent = options.hookAgent ?? 'codex'
    hookRows.set(PANE_KEY, [
      {
        paneKey: PANE_KEY,
        tabId: TAB_ID,
        worktreeId,
        connectionId: null,
        receivedAt: 10,
        stateStartedAt: 10,
        agentType: hookAgent,
        state: 'done',
        prompt: '',
        providerSessionOnly: true,
        providerSession:
          hookAgent === 'codex'
            ? { key: 'session_id', id: THREAD_ID, transcriptPath: rolloutPathA }
            : { key: 'session_id', id: THREAD_ID }
      }
    ])
  }
  const tabLaunchAgent = options?.plainShellTab ? undefined : (agent ?? undefined)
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
          ...(tabLaunchAgent ? { launchAgent: tabLaunchAgent } : {})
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
    sleepingAgentSessionsByPaneKey:
      agent && !options?.hookOnly
        ? {
            [PANE_KEY]: {
              worktreeId,
              tabId: TAB_ID,
              paneKey: PANE_KEY,
              agent,
              origin: 'live',
              prompt: '',
              state: 'done',
              capturedAt: 1,
              updatedAt: 1,
              providerSession: { key: 'session_id', id: THREAD_ID, transcriptPath: rolloutPathA }
            }
          }
        : {}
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
  const store = withDurableRuntimeStore(
    withRuntimePaneAdmission({
      getWorkspaceSession: () => session,
      getWorkspaceSessionHostIds: () => ['local'],
      parts: {
        sessionSnapshots: {
          setWorkspaceSession: (next: WorkspaceSessionState) => {
            session = next
          }
        },
        ptyBindings: { persistPtyBinding: () => true }
      },
      getSettings: () => settings,
      getRepos: () => [repo],
      getRepo: (id: string) => (id === repo.id ? repo : undefined),
      getAllWorktreeMeta: () => ({}),
      setWorktreeMeta: (_target: unknown, updates: Record<string, unknown>) => updates
    })
  )
  const spawnDeps = {
    ...codexSpawnDeps(settings, homeA, homeB),
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the fake carries the binding checks preflight makes.
    store: store as never
  }
  const spawned: { codexHome?: string | null; command?: string; afterOldExit?: boolean } = {}
  /** false: the spawn launches no Codex, so it takes no armed account restart. */
  const spawnLaunches = { codex: true }
  const killed: string[] = []
  const exited = new Set<string>()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the fake carries every store method a pane start reaches.
  const runtime = new LayoutCommandRunProbe(store as never, undefined, {
    getAgentProviderSessionRowsForPane: (paneKey) => hookRows.get(paneKey) ?? [],
    getPaneAgentIdentity: (paneKey, saved) => {
      const row = hookRows.get(paneKey)?.[0]
      return row
        ? { status: { ...row, state: 'done' as const }, ended: options?.endedHookRow === true }
        : savedPaneIdentity(paneKey, saved)
    },
    reconcileAgentStatusForEndedProcess: (paneKeys, sleep) => {
      // Mirrors agentHookServer.reconcileEndedProcessForPaneKeys: non-reversible stops drop live hook rows.
      if (sleep) {
        return
      }
      for (const paneKey of paneKeys) {
        hookRows.delete(paneKey)
      }
    }
  })
  runtime.registerPty(OLD_PTY, worktreeId, null, { tabId: TAB_ID, leafId: LEAF_ID })
  /** The killed Codex's exit, which reaches main after its kill returned; -1 certifies no death. */
  const exitOld = async (exitCode = 0): Promise<void> => {
    exited.add(OLD_PTY)
    // Mirrors bind-listeners.ts: clearProviderPtyState clears agentHookServer state for the exiting PTY's pane before onPtyExit.
    if (exitCode >= 0) {
      hookRows.delete(PANE_KEY)
    }
    await runtime.onPtyExit(OLD_PTY, exitCode)
  }
  runtime.setPtyController({
    write: () => true,
    kill: (ptyId) => {
      killed.push(ptyId)
      return true
    },
    getForegroundProcess: async () => null,
    spawn: async (spawnArgs) => {
      const ctx = createRuntimePtySpawnState(spawnDeps, spawnArgs)
      // As the runtime spawn takes a local Codex pane's armed restart.
      await prepareRuntimePtySpawn(
        ctx,
        spawnLaunches.codex
          ? takeRuntimeCodexAccountRestart(ptySpawnPaneFromIds(spawnArgs)?.paneKey)
          : undefined
      )
      spawned.codexHome = ctx.selectedCodexHomePath
      spawned.afterOldExit = exited.has(OLD_PTY)
      spawned.command = ctx.launchCommand
      bindPane('pty-new')
      runtime.registerPty('pty-new', worktreeId, null, { tabId: TAB_ID, leafId: LEAF_ID })
      return { id: 'pty-new' }
    }
  })
  const pane: RestoredPane = { worktreeId, tabId: TAB_ID, leafId: LEAF_ID }
  const target = { workspace: worktreeId, tabId: TAB_ID, paneKey: PANE_KEY }
  const restartCommand: WindowLayoutCommand = { type: 'restartPane', ...target }
  const startCommand: WindowLayoutCommand = { type: 'startPane', ...target }
  /** Main's restartPane: the stop before its write, the write's cleared binding, then the start. */
  const beginRestart = (): Promise<StartedPty | null> => {
    expect(runtime.commandRun(restartCommand)?.stopBeforeWrite?.([OLD_PTY])).toBe(true)
    bindPane(null)
    return runtime.startPane(restartCommand, pane)
  }
  const restart = async (): Promise<StartedPty | null> => {
    const started = beginRestart()
    if (killed.includes(OLD_PTY)) {
      await exitOld()
    }
    return started
  }
  return {
    runtime,
    homeA,
    homeB,
    spawned,
    spawnLaunches,
    pane,
    restartCommand,
    startCommand,
    bindPane,
    beginRestart,
    exitOld,
    restart
  }
}

describe('main restarting a Codex pane after a manual account switch', () => {
  it.skipIf(process.platform === 'win32')(
    'starts the replacement only once the killed Codex exited',
    async () => {
      const codexPane = await runningCodexPane(true)
      const { ptyHost } = codexPane.runtime.parts
      const waitForExit = ptyHost.waitForPtyExitRecord.bind(ptyHost)
      const waiting = Promise.withResolvers<void>()
      vi.spyOn(ptyHost, 'waitForPtyExitRecord').mockImplementation((ptyId, timeoutMs) => {
        waiting.resolve()
        return waitForExit(ptyId, timeoutMs)
      })

      const restarting = codexPane.beginRestart()
      // A start that did not wait settles here, before the exit.
      await Promise.race([waiting.promise, restarting])
      expect(codexPane.spawned.codexHome).toBeUndefined()
      await codexPane.exitOld()
      await restarting

      expect(codexPane.spawned.afterOldExit).toBe(true)
      expect(codexPane.spawned.codexHome).toBe(codexPane.homeB)
    }
  )

  it('keeps the thread on its account when the killed Codex never reported its exit', async () => {
    const codexPane = await runningCodexPane(true)
    vi.spyOn(codexPane.runtime.parts.ptyHost, 'waitForPtyExitRecord').mockResolvedValue(false)

    await codexPane.beginRestart()

    expect(codexPane.spawned.codexHome).toBe(codexPane.homeA)
    expect(codexPane.spawned.command).toContain(THREAD_ID)
  })

  it('keeps the thread on its account when history is not shared', async () => {
    const codexPane = await runningCodexPane(false)

    await codexPane.restart()

    expect(codexPane.spawned.codexHome).toBe(codexPane.homeA)
    expect(codexPane.spawned.command).toContain(THREAD_ID)
  })

  it.skipIf(process.platform === 'win32')(
    'resumes a hook-only Codex thread on the selected account even after the killed PTY clears hook rows',
    async () => {
      const codexPane = await runningCodexPane(true, 'codex', {
        hookOnly: true,
        plainShellTab: true
      })

      await codexPane.restart()

      expect(codexPane.spawned.codexHome).toBe(codexPane.homeB)
      expect(codexPane.spawned.command).toContain(THREAD_ID)
    }
  )

  it('does not capture pre-kill hook rows or resurrect a saved record or fallbackLaunchAgent when the agent had already ended by user', async () => {
    const endedPane = await runningCodexPane(true, 'codex', {
      plainShellTab: true,
      endedHookRow: true
    })
    const restartWithAgent: WindowLayoutCommand = {
      ...endedPane.restartCommand,
      launchAgent: 'codex'
    }

    expect(endedPane.runtime.commandRun(restartWithAgent)?.stopBeforeWrite?.([OLD_PTY])).toBe(true)
    endedPane.bindPane(null)
    // Exit wipes live hook rows before replacement starts; pre-kill refusal must still hold even with a saved record.
    await endedPane.exitOld()
    await expect(endedPane.runtime.startPane(restartWithAgent, endedPane.pane)).resolves.toEqual(
      expect.objectContaining({ id: 'pty-new' })
    )

    expect(endedPane.spawned.command).toBeUndefined()
  })
})

describe('Windows Codex account-switch Restart through layout.apply', () => {
  const realPlatform = process.platform
  const WIN_OLD_PTY = 'pty-old-win'

  beforeEach(() => {
    platformState.fixtureRoot = dataDir
    paneAccountRegistryInternals.resetCache()
    Object.defineProperty(process, 'platform', { configurable: true, value: 'win32' })
  })

  afterEach(() => {
    platformState.fixtureRoot = ''
    Object.defineProperty(process, 'platform', { configurable: true, value: realPlatform })
    ptyIncarnationById.delete(WIN_OLD_PTY)
    paneAccountRegistryInternals.resetCache()
  })

  async function windowsCodexPane(
    automaticAccountSwitching: boolean,
    agentState: 'done' | 'working' = 'done'
  ) {
    const repoPath = join(dataDir, 'repo-win')
    await mkdir(repoPath, { recursive: true })
    const worktreeId = 'folder:ws-win'
    const folderWorkspace = storeFolderWorkspace({
      id: 'ws-win',
      projectGroupId: 'group',
      folderPath: repoPath
    })
    const { homeA, homeB, rolloutPathA } = await codexAccountHomes(repoPath)
    const sharedLocks = join(dataDir, 'shared-locks')
    const linkType = realPlatform === 'win32' ? 'junction' : 'dir'
    await mkdir(sharedLocks, { recursive: true })
    await mkdir(join(dataDir, 'home', '.codex'), { recursive: true })
    await symlink(sharedLocks, join(homeA, writerLocks.WRITER_LOCKS), linkType)
    await symlink(sharedLocks, join(homeB, writerLocks.WRITER_LOCKS), linkType)
    const account = (id: string, email: string, managedHomePath: string) => ({
      id,
      email,
      managedHomePath,
      createdAt: 1,
      updatedAt: 1,
      lastAuthenticatedAt: 100
    })
    const settings: GlobalSettings = {
      ...getDefaultSettings(dataDir),
      automaticAccountSwitching,
      codexShareHistoryAcrossAccounts: true,
      activeCodexManagedAccountId: 'acc-b',
      activeCodexManagedAccountIdsByRuntime: { host: 'acc-b', wsl: {} },
      codexManagedAccounts: [
        account('acc-a', 'a@example.test', homeA),
        account('acc-b', 'b@example.test', homeB)
      ]
    }
    const baseSession = getDefaultWorkspaceSession()
    const tab = {
      id: TAB_ID,
      ptyId: WIN_OLD_PTY,
      worktreeId,
      title: 'Codex',
      customTitle: null,
      color: null,
      sortOrder: 0,
      createdAt: 1,
      launchAgent: 'codex' as const
    }
    let session: WorkspaceSessionState = {
      ...baseSession,
      tabsByWorktree: { [worktreeId]: [tab] },
      terminalLayoutsByTabId: {
        [TAB_ID]: {
          root: { type: 'leaf', leafId: LEAF_ID },
          activeLeafId: LEAF_ID,
          expandedLeafId: null,
          ptyIdsByLeafId: { [LEAF_ID]: WIN_OLD_PTY }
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
          state: agentState,
          capturedAt: 1,
          updatedAt: 1,
          providerSession: { key: 'session_id', id: THREAD_ID, transcriptPath: rolloutPathA }
        }
      }
    }
    const store = withRuntimePaneAdmission(
      withDurableRuntimeStore(
        partialRuntimeStore({
          getProjectGroups: () => [],
          getProjects: () => [],
          getProjectHostSetups: () => [],
          getFolderWorkspaces: () => [folderWorkspace],
          getFolderWorkspace: (id: string) => (id === 'ws-win' ? folderWorkspace : undefined),
          getWorkspaceSession: () => session,
          getWorkspaceSessionHostIds: () => ['local'],
          parts: {
            sessionSnapshots: {
              setWorkspaceSession: (next: WorkspaceSessionState) => {
                session = next
              }
            },
            ptyBindings: { persistPtyBinding: async () => true }
          },
          getSettings: () => settings,
          getAllWorktreeMeta: () => ({})
        })
      )
    )
    const spawnDeps = codexSpawnDeps(settings, homeA, homeB)
    const spawns: {
      id: string
      codexHome?: string | null
      command?: string
      afterOldExit: boolean
    }[] = []
    const killed: string[] = []
    const stoppedAndWaited: string[] = []
    const exited = new Set<string>()
    const telemetry = vi.spyOn(telemetryClient, 'track').mockReturnValue(true)
    const runtime = new OrcaRuntimeService(store, undefined, {
      getAgentProviderSessionRowsForPane: () => [],
      getPaneAgentIdentity: savedPaneIdentity
    })
    runtime.registerPty(WIN_OLD_PTY, worktreeId, null, {
      tabId: TAB_ID,
      leafId: LEAF_ID,
      incarnationId: 'inc-old'
    })
    setPtyOwnership(WIN_OLD_PTY, LOCAL_EXECUTION_HOST_ID)
    ptyIncarnationById.set(WIN_OLD_PTY, 'inc-old')
    recordCodexPaneAccount(WIN_OLD_PTY, {
      selectionKey: 'host',
      accountId: 'acc-a',
      homeRoute: 'account-home'
    })
    runtime.setPtyController({
      write: () => true,
      kill: (ptyId) => (killed.push(ptyId), true),
      stopAndWait: async (ptyId) => {
        stoppedAndWaited.push(ptyId)
        exited.add(ptyId)
        await runtime.onPtyExit(ptyId, 0, 'inc-old', { hostExitConfirmed: true })
        return true
      },
      getForegroundProcess: async () => 'codex',
      prepareCodexAccountRestart: async (args) => {
        const prepared = await prepareWindowsCodexAccountRestart({
          ...args,
          shareHistoryAcrossAccounts: settings.codexShareHistoryAcrossAccounts !== false,
          prepareCodexResumeHome: spawnDeps.prepareCodexResumeHome
        })
        const keptOldAccount = prepared?.keptOldAccount === true
        const release = armRuntimeCodexAccountRestart(args.paneKey, {
          resumeOnSelectedAccount: !keptOldAccount,
          ...(prepared ? { prepared: prepared.prepared } : {})
        })
        return { release, ...(keptOldAccount ? { keptOldAccount: true } : {}) }
      },
      spawn: async (spawnArgs) => {
        const ctx = createRuntimePtySpawnState(spawnDeps, {
          ...spawnArgs,
          persistHostSessionBinding: false
        })
        await prepareRuntimePtySpawn(
          ctx,
          takeRuntimeCodexAccountRestart(ptySpawnPaneFromIds(spawnArgs)?.paneKey)
        )
        const id = `pty-new-${spawns.length + 1}`
        spawns.push({
          id,
          codexHome: ctx.selectedCodexHomePath,
          command: ctx.launchCommand,
          afterOldExit: exited.has(WIN_OLD_PTY)
        })
        const layout = session.terminalLayoutsByTabId[TAB_ID]!
        session = {
          ...session,
          terminalLayoutsByTabId: {
            ...session.terminalLayoutsByTabId,
            [TAB_ID]: { ...layout, ptyIdsByLeafId: { [LEAF_ID]: id } }
          }
        }
        runtime.registerPty(id, worktreeId, null, {
          tabId: TAB_ID,
          leafId: LEAF_ID,
          incarnationId: `inc-new-${spawns.length}`
        })
        return { id }
      }
    })
    const command: WindowLayoutCommand = {
      type: 'restartPane',
      workspace: worktreeId,
      tabId: TAB_ID,
      paneKey: PANE_KEY
    }
    return {
      runtime,
      worktreeId,
      homeB,
      rolloutPathA,
      command,
      spawns,
      killed,
      stoppedAndWaited,
      telemetry,
      boundPtyId: () => session.terminalLayoutsByTabId[TAB_ID]?.ptyIdsByLeafId?.[LEAF_ID],
      applyRestart: () =>
        runtime.parts.layout.splitWorkspaces.applyClient(command, undefined, undefined)
    }
  }

  it.each([false, true])(
    'moves to the chosen account after exit and writer-lock proof with automatic switching %s',
    async (automaticAccountSwitching) => {
      const env = await windowsCodexPane(automaticAccountSwitching)
      const events: string[] = []
      vi.spyOn(writerLocks, 'startCodexThreadLockProbe').mockImplementation(
        async (_dirs, _hold, _tids, _onSpawn, _sids, opts) => {
          events.push(`probe:${opts?.windowsWriterProbe}`)
          return opts?.windowsWriterProbe === 'check' ? { answer: 'held' } : { answer: 'idle' }
        }
      )

      const reply = await env.applyRestart()

      expect(reply).toMatchObject({ ok: true, result: { ptyId: 'pty-new-1' } })
      expect(events).toEqual(['probe:check', 'probe:wait'])
      expect(env.killed).toEqual([])
      expect(env.stoppedAndWaited).toEqual([WIN_OLD_PTY])
      expect(env.spawns).toEqual([
        {
          id: 'pty-new-1',
          codexHome: env.homeB,
          command: expect.stringContaining(THREAD_ID),
          afterOldExit: true
        }
      ])
      expect(env.telemetry).toHaveBeenCalledWith('windows_codex_restart_result', {
        result: 'moved'
      })
    }
  )

  it('refuses before stopping when lock is not proven, keeping the old terminal bound', async () => {
    const env = await windowsCodexPane(false)
    vi.spyOn(writerLocks, 'startCodexThreadLockProbe').mockResolvedValue({ answer: 'idle' })

    const reply = await env.applyRestart()

    expect(reply).toMatchObject({ ok: false, code: CODEX_WINDOWS_RESTART_KEPT_RUNNING })
    expect(env.stoppedAndWaited).toEqual([])
    expect(env.killed).toEqual([])
    expect(env.spawns).toEqual([])
    expect(env.boundPtyId()).toBe(WIN_OLD_PTY)
    expect(env.telemetry).toHaveBeenCalledWith('windows_codex_restart_result', {
      result: 'account_preparation_failed'
    })
  })

  it('moves while Codex is working without refusing for turn state', async () => {
    const env = await windowsCodexPane(false, 'working')
    vi.spyOn(writerLocks, 'startCodexThreadLockProbe')
      .mockResolvedValueOnce({ answer: 'held' })
      .mockResolvedValueOnce({ answer: 'idle' })

    const reply = await env.applyRestart()

    expect(reply).toMatchObject({ ok: true, result: { ptyId: 'pty-new-1' } })
    expect(env.stoppedAndWaited).toEqual([WIN_OLD_PTY])
    expect(env.spawns).toHaveLength(1)
    expect(env.spawns[0]?.codexHome).toBe(env.homeB)
  })

  it('gives one stop and one start on double press (even during owner read) and blocks competing stops', async () => {
    const env = await windowsCodexPane(false)
    const ownerGate = Promise.withResolvers<void>()
    const realReadOwner = codexRestartRuntime.readCodexRestartOwner
    vi.spyOn(codexRestartRuntime, 'readCodexRestartOwner').mockImplementation(async (ptyId) => {
      await ownerGate.promise
      return realReadOwner(ptyId)
    })
    const probeGate = Promise.withResolvers<void>()
    const probeStarted = Promise.withResolvers<void>()
    vi.spyOn(writerLocks, 'startCodexThreadLockProbe').mockImplementation(
      async (_dirs, _hold, _tids, _onSpawn, _sids, opts) => {
        if (opts?.windowsWriterProbe === 'check') {
          probeStarted.resolve()
          await probeGate.promise
          return { answer: 'held' }
        }
        return { answer: 'idle' }
      }
    )

    const first = env.applyRestart()
    const second = env.applyRestart()
    expect(await second).toMatchObject({ ok: false, code: CODEX_WINDOWS_RESTART_KEPT_RUNNING })
    expect(env.runtime.parts.stops.stopLayoutCommandTerminals(env.command, [WIN_OLD_PTY])).toBe(
      false
    )

    ownerGate.resolve()
    await probeStarted.promise
    // Waiting for the lock check blocks no other layout write or resume-order work.
    const renamed = await env.runtime.parts.layout.splitWorkspaces.applyClient(
      {
        type: 'renameTab',
        workspace: env.worktreeId,
        tabId: TAB_ID,
        kind: 'custom',
        title: 'Renamed'
      },
      undefined,
      undefined
    )
    expect(renamed).toMatchObject({ ok: true })
    expect(env.runtime.parts.stops.stopLayoutCommandTerminals(env.command, [WIN_OLD_PTY])).toBe(
      false
    )

    probeGate.resolve()
    expect(await first).toMatchObject({ ok: true, result: { ptyId: 'pty-new-1' } })
    expect(env.killed).toEqual([])
    expect(env.stoppedAndWaited).toEqual([WIN_OLD_PTY])
    expect(env.spawns).toHaveLength(1)
    expect(env.spawns[0]?.codexHome).toBe(env.homeB)
  })

  it('moves a reopened and untouched Codex whose earlier resume claim is still open', async () => {
    const env = await windowsCodexPane(false)
    const priorClaim = env.runtime.parts.resume.agentSessionResumeClaims.claim(
      {
        agent: 'codex',
        providerSession: { key: 'session_id', id: THREAD_ID, transcriptPath: env.rolloutPathA }
      },
      PANE_KEY
    )
    expect(priorClaim).not.toBeNull()
    priorClaim?.bind(WIN_OLD_PTY)
    vi.spyOn(writerLocks, 'startCodexThreadLockProbe')
      .mockResolvedValueOnce({ answer: 'held' })
      .mockResolvedValueOnce({ answer: 'idle' })

    const reply = await env.applyRestart()

    expect(reply).toMatchObject({ ok: true, result: { ptyId: 'pty-new-1' } })
    expect(env.stoppedAndWaited).toEqual([WIN_OLD_PTY])
    expect(env.spawns).toHaveLength(1)
    expect(env.spawns[0]?.codexHome).toBe(env.homeB)
  })
})
