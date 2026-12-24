import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type * as CodexHomeWslEnv from '../../../pty/shell-startup/codex-home-wsl-env'
import type * as AgentResumeRecordedOs from '../../../../shared/agent-launch/startup/agent-resume-recorded-os'
import { LAYOUT_CACHE_ORACLE_ENV } from '../../../../shared/workspace-layout/layout-cache-oracle-diff'
import {
  getDefaultSettings,
  getDefaultWorkspaceSession
} from '../../../../shared/orca-profiles/constants'
import type { AgentStatusIpcPayload } from '../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import { createCodexSessionResumeLaunchPreparation } from '../../../codex/history/resume/codex-session-resume-launch-preparation'
import {
  forgetCodexPaneAccount,
  recordCodexPaneAccount
} from '../../../codex/configuration/homes/codex-pane-account-registry'
import * as writerLocks from '../../../codex/history/shared-store/codex-thread-writer-locks'
import {
  noCodexResumeLaunch,
  prepareCodexResumeHome,
  reconcileSharedRuntimeResumeHome,
  resolveCodexResumeLaunch
} from '../../../ipc/pty/host-env/codex-resume'
import {
  takeRuntimeCodexAccountRestart,
  takeRuntimeWindowsFallbackSpawn
} from '../../../ipc/pty/host-env/codex-restart-runtime'
import { ptySpawnPaneFromIds } from '../../../ipc/pty/host-env/spawn-pane-env'
import { prepareRuntimePtySpawn } from '../../../ipc/pty/runtime/spawn-preflight'
import { makeRuntimePtySpawnTestDeps } from '../../../ipc/pty/runtime/spawn-preflight-test-deps-fixture'
import { createRuntimePtySpawnState } from '../../../ipc/pty/runtime/spawn-state'
import { OrcaRuntimeService } from '../../orca-runtime'
import {
  withDurableRuntimeStore,
  withRuntimePaneAdmission
} from '../../construction/test-context/runtime-durable-store-fixture'
import type { LayoutCommandRunOptions, WindowLayoutCommand } from '../layout/runtime-layout-apply'
import type { RestoredPane, StartedPty } from '../recovery/restored-pane-start'

const TAB_ID = 'tab_codex_restart'
const LEAF_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const PANE_KEY = `${TAB_ID}:${LEAF_ID}`
const THREAD_ID = '00000000-0000-4000-8000-000000000786'
const OLD_PTY = 'pty-old'

// The selected home's index recovery reads its state DB on the foreign SQLite reader worker.
vi.mock(
  import('../../../codex/history/index/codex-state-db-backfill-recovery'),
  async (original) => ({
    ...(await original()),
    ensureCodexStateDbBackfillRecoveryStarted: async () => {}
  })
)

// Simulating Windows on POSIX reuses POSIX fixture paths; keep path-syntax platform checks native to the fixture.
const platformDeps = vi.hoisted(() => {
  const state = {
    actualPlatform: process.platform,
    windowsPathsActive: false,
    fixtureRoot: ''
  }
  return {
    state,
    isFixturePath: (value: string | undefined): boolean => {
      if (!value || !state.fixtureRoot) {
        return false
      }
      return (
        value === state.fixtureRoot ||
        value.startsWith(`${state.fixtureRoot}/`) ||
        value.startsWith(`${state.fixtureRoot}\\`)
      )
    },
    simulatesWindowsOnPosix: (): boolean =>
      state.windowsPathsActive && state.actualPlatform !== 'win32'
  }
})

vi.mock('../../../pty/shell-startup/codex-home-wsl-env', async (importOriginal) => {
  const actual = await importOriginal<typeof CodexHomeWslEnv>()
  return {
    ...actual,
    isWslCodexHomeForHost: (...args: Parameters<typeof actual.isWslCodexHomeForHost>) =>
      platformDeps.simulatesWindowsOnPosix() && platformDeps.isFixturePath(args[0])
        ? false
        : actual.isWslCodexHomeForHost(...args)
  }
})

vi.mock(
  '../../../../shared/agent-launch/startup/agent-resume-recorded-os',
  async (importOriginal) => {
    const actual = await importOriginal<typeof AgentResumeRecordedOs>()
    return {
      ...actual,
      agentSessionRecordedOnAnotherOs: (
        ...args: Parameters<typeof actual.agentSessionRecordedOnAnotherOs>
      ) =>
        platformDeps.simulatesWindowsOnPosix() &&
        (platformDeps.isFixturePath(args[0].cwd) ||
          platformDeps.isFixturePath(args[0].transcriptPath))
          ? false
          : actual.agentSessionRecordedOnAnotherOs(...args),
      sessionPathUnopenableOnHost: (
        ...args: Parameters<typeof actual.sessionPathUnopenableOnHost>
      ) =>
        platformDeps.simulatesWindowsOnPosix() && platformDeps.isFixturePath(args[0])
          ? false
          : actual.sessionPathUnopenableOnHost(...args)
    }
  }
)

function simulateWindowsPlatform(): () => void {
  const realPlatform = process.platform
  platformDeps.state.windowsPathsActive = true
  Object.defineProperty(process, 'platform', { configurable: true, value: 'win32' })
  return () => {
    platformDeps.state.windowsPathsActive = false
    Object.defineProperty(process, 'platform', { configurable: true, value: realPlatform })
  }
}

/** Main's side of a layout command, as the layout writer runs it. */
class LayoutCommandRunProbe extends OrcaRuntimeService {
  commandRun(command: WindowLayoutCommand): LayoutCommandRunOptions | undefined {
    return this.layoutCommandRun(command)
  }

  startPane(command: WindowLayoutCommand, pane: RestoredPane): Promise<StartedPty | null> {
    return this.startLayoutCommandPane(command, pane)
  }

  showStart(paneKey: string, start: 'starting' | 'clear' | { failed: unknown }): void {
    this.showRestoredPaneStart(paneKey, start)
  }

  keptOldFact(paneKey: string, binding: string): true | null {
    return this.paneFactSources().paneCodexRestartKeptOldAccount?.(paneKey, binding) ?? null
  }
}

let dataDir = ''

beforeEach(async () => {
  vi.stubEnv(LAYOUT_CACHE_ORACLE_ENV, '1')
  dataDir = await mkdtemp(join(tmpdir(), 'orca-restart-pane-codex-'))
  platformDeps.state.fixtureRoot = dataDir
  vi.stubEnv('ORCA_USER_DATA_PATH', dataDir)
  // The system Codex home (~/.codex) is trusted for resume: keep it inside the temp dir.
  vi.stubEnv('HOME', join(dataDir, 'home'))
  vi.stubEnv('USERPROFILE', join(dataDir, 'home'))
})
afterEach(async () => {
  platformDeps.state.windowsPathsActive = false
  platformDeps.state.fixtureRoot = ''
  Object.defineProperty(process, 'platform', {
    configurable: true,
    value: platformDeps.state.actualPlatform
  })
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  await rm(dataDir, { recursive: true, force: true })
})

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
    wsl?: boolean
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
    codexShareHistoryAcrossAccounts: shareHistoryAcrossAccounts,
    codexManagedAccounts: [
      {
        id: 'acc-a',
        email: 'a@example.test',
        managedHomePath: homeA,
        createdAt: 1,
        updatedAt: 1,
        lastAuthenticatedAt: 1
      },
      {
        id: 'acc-b',
        email: 'b@example.test',
        managedHomePath: homeB,
        createdAt: 2,
        updatedAt: 2,
        lastAuthenticatedAt: 2
      }
    ]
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
      setWorkspaceSession: (next: WorkspaceSessionState) => {
        session = next
      },
      getSettings: () => settings,
      getRepos: () => [repo],
      getRepo: (id: string) => (id === repo.id ? repo : undefined),
      getAllWorktreeMeta: () => ({}),
      setWorktreeMeta: (_target: unknown, updates: Record<string, unknown>) => updates,
      persistPtyBinding: () => true,
      flushOrThrow: () => undefined
    })
  )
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
  const spawnDeps = {
    ...makeRuntimePtySpawnTestDeps(),
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the fake carries the binding checks preflight makes.
    store: store as never,
    getSettings: () => settings,
    getSelectedCodexHomePath: () => homeB,
    prepareCodexResumeHome: (args: Parameters<typeof prepareCodexResumeHome>[1]) =>
      prepareCodexResumeHome(prepareCodexSessionResumeForLaunch, args),
    resolveCodexResumeLaunch,
    noCodexResumeLaunch,
    reconcileSharedRuntimeResumeHome
  }
  const spawned: {
    codexHome?: string | null
    command?: string
    afterOldExit?: boolean
    windowsFallbackSpawn?: boolean
    codexRestartKeptOldAccount?: boolean
  } = {}
  /** false: the spawn launches no Codex, so it takes no armed account restart. */
  const spawnLaunches = { codex: true }
  const killed: string[] = []
  const exited = new Set<string>()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the fake carries every store method a pane start reaches.
  const runtime = new LayoutCommandRunProbe(store as never, undefined, {
    getAgentProviderSessionRowsForPane: (paneKey) => hookRows.get(paneKey) ?? [],
    getPaneAgentIdentity: (paneKey, saved) => {
      const row = hookRows.get(paneKey)?.[0]
      if (row) {
        return {
          status: { ...row, state: 'done' as const },
          ended: options?.endedHookRow === true
        }
      }
      if (!saved) {
        return null
      }
      return {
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
  runtime.registerPty(
    OLD_PTY,
    worktreeId,
    null,
    { tabId: TAB_ID, leafId: LEAF_ID },
    options?.wsl === true
  )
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
      try {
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
        spawned.windowsFallbackSpawn = takeRuntimeWindowsFallbackSpawn(ctx)
        spawned.codexRestartKeptOldAccount = ctx.codexRestartKeptOldAccount === true
        bindPane('pty-new')
        runtime.registerPty('pty-new', worktreeId, null, { tabId: TAB_ID, leafId: LEAF_ID })
        return {
          id: 'pty-new',
          ...(ctx.codexRestartKeptOldAccount ? { codexRestartKeptOldAccount: true as const } : {})
        }
      } finally {
        await ctx.releaseWindowsWriterHold?.()
      }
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
  it('moves a Windows main-restarted Codex pane to the selected account when no writer holds the thread', async () => {
    const codexPane = await runningCodexPane(true)
    await mkdir(join(codexPane.homeA, writerLocks.WRITER_LOCKS), { recursive: true })
    vi.spyOn(writerLocks, 'startCodexThreadLockProbe').mockResolvedValue({ answer: 'idle' })
    const releaseHold = vi.fn(async () => {})
    const holdLock = vi
      .spyOn(writerLocks, 'holdThreadLockFolders')
      .mockResolvedValue({ stillHeld: () => true, release: releaseHold })
    const restorePlatform = simulateWindowsPlatform()
    try {
      await codexPane.restart()
    } finally {
      restorePlatform()
    }

    expect(codexPane.spawned.codexHome).toBe(codexPane.homeB)
    expect(codexPane.spawned.command).toContain(THREAD_ID)
    expect(holdLock).toHaveBeenCalledWith(
      expect.arrayContaining([
        await realpath(join(codexPane.homeA, writerLocks.WRITER_LOCKS)),
        await realpath(join(codexPane.homeB, writerLocks.WRITER_LOCKS))
      ]),
      undefined,
      [THREAD_ID]
    )
    expect(releaseHold).toHaveBeenCalledTimes(1)
    expect(codexPane.spawned.codexRestartKeptOldAccount).toBe(false)
  })

  it('keeps a Windows main-restarted Codex pane on its account when another writer holds the thread', async () => {
    const codexPane = await runningCodexPane(true)
    await mkdir(join(codexPane.homeA, writerLocks.WRITER_LOCKS), { recursive: true })
    recordCodexPaneAccount(OLD_PTY, {
      selectionKey: 'host',
      accountId: 'acc-a',
      homeRoute: 'account-home'
    })
    const probe = vi
      .spyOn(writerLocks, 'startCodexThreadLockProbe')
      .mockResolvedValue({ answer: 'held' })
    const restorePlatform = simulateWindowsPlatform()
    try {
      await codexPane.restart()
    } finally {
      forgetCodexPaneAccount(OLD_PTY)
      restorePlatform()
    }

    expect(probe.mock.calls[0]).toEqual([
      [await realpath(join(codexPane.homeA, writerLocks.WRITER_LOCKS))],
      false,
      [],
      undefined,
      [THREAD_ID],
      { windowsWriterProbe: 'check' }
    ])
    expect(codexPane.spawned.codexHome).toBe(codexPane.homeA)
    expect(codexPane.spawned.command).toContain(THREAD_ID)
    expect(codexPane.spawned.codexRestartKeptOldAccount).toBe(true)
    expect(codexPane.spawned.windowsFallbackSpawn).toBe(false)
    const binding = 'pty-new#'
    expect(codexPane.runtime.keptOldFact(PANE_KEY, binding)).toBe(true)
    codexPane.runtime.showStart(PANE_KEY, 'clear')
    expect(codexPane.runtime.keptOldFact(PANE_KEY, binding)).toBe(true)
    codexPane.runtime.showStart(PANE_KEY, 'starting')
    expect(codexPane.runtime.keptOldFact(PANE_KEY, binding)).toBeNull()
  })

  it('does not wait for a Windows WSL Codex pane to exit before a restart', async () => {
    const codexPane = await runningCodexPane(true, 'codex', { wsl: true })
    const waitForExit = vi.spyOn(codexPane.runtime, 'waitForPtyExitRecord').mockResolvedValue(false)
    const restorePlatform = simulateWindowsPlatform()
    try {
      await codexPane.restart()
    } finally {
      restorePlatform()
    }

    expect(waitForExit).not.toHaveBeenCalled()
    expect(codexPane.spawned.codexHome).toBe(codexPane.homeA)
    expect(codexPane.spawned.command).toContain(THREAD_ID)
  })

  it.skipIf(process.platform === 'win32')(
    'resumes the thread on the selected account when history is shared',
    async () => {
      const codexPane = await runningCodexPane(true)

      await codexPane.restart()

      expect(codexPane.spawned.codexHome).toBe(codexPane.homeB)
      expect(codexPane.spawned.command).toContain(THREAD_ID)
    }
  )

  it.skipIf(process.platform === 'win32')(
    'starts the replacement only once the killed Codex exited',
    async () => {
      const codexPane = await runningCodexPane(true)
      const waitForExit = codexPane.runtime.waitForPtyExitRecord.bind(codexPane.runtime)
      const waiting = Promise.withResolvers<void>()
      vi.spyOn(codexPane.runtime, 'waitForPtyExitRecord').mockImplementation((ptyId, timeoutMs) => {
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
    vi.spyOn(codexPane.runtime, 'waitForPtyExitRecord').mockResolvedValue(false)

    await codexPane.beginRestart()

    expect(codexPane.spawned.codexHome).toBe(codexPane.homeA)
    expect(codexPane.spawned.command).toContain(THREAD_ID)
  })

  it('keeps the thread on its account when the killed Codex exit is not certified', async () => {
    const codexPane = await runningCodexPane(true)

    const restarting = codexPane.beginRestart()
    // A failed or timed-out daemon kill reports this exit while the old Codex may still run.
    await codexPane.exitOld(-1)
    await restarting

    expect(codexPane.spawned.codexHome).toBe(codexPane.homeA)
    expect(codexPane.spawned.command).toContain(THREAD_ID)
  })

  it('starts a non-Codex pane at once, without waiting for the old exit', async () => {
    const shellPane = await runningCodexPane(true, null)
    // An old terminal that never exits cannot hold a restart that moves no account.
    vi.spyOn(shellPane.runtime, 'waitForPtyExitRecord').mockReturnValue(new Promise(() => {}))

    await expect(shellPane.beginRestart()).resolves.toEqual(
      expect.objectContaining({ id: 'pty-new' })
    )

    expect(shellPane.spawned.afterOldExit).toBe(false)
    expect(takeRuntimeCodexAccountRestart(PANE_KEY)).toBeUndefined()
  })

  it('keeps the thread on its account when history is not shared', async () => {
    const codexPane = await runningCodexPane(false)

    await codexPane.restart()

    expect(codexPane.spawned.codexHome).toBe(codexPane.homeA)
    expect(codexPane.spawned.command).toContain(THREAD_ID)
  })

  it('arms nothing for a startPane, which keeps the thread on its account', async () => {
    const codexPane = await runningCodexPane(true)
    codexPane.bindPane(null)

    await codexPane.runtime.startPane(codexPane.startCommand, codexPane.pane)

    expect(codexPane.spawned.codexHome).toBe(codexPane.homeA)
    expect(codexPane.spawned.command).toContain(THREAD_ID)
  })

  it('keeps an exited pane on its account', async () => {
    const codexPane = await runningCodexPane(true)
    // A fresh spawn's startup failure keeps its pane, showing the exit.
    codexPane.runtime.noteTerminalSpawnCommit({ id: OLD_PTY })
    await codexPane.exitOld(1)

    await codexPane.restart()

    expect(codexPane.spawned.codexHome).toBe(codexPane.homeA)
    expect(codexPane.spawned.command).toContain(THREAD_ID)
    expect(takeRuntimeCodexAccountRestart(PANE_KEY)).toBeUndefined()
  })

  it('leaves nothing armed once a start that spawned no Codex settles', async () => {
    const codexPane = await runningCodexPane(true)
    codexPane.spawnLaunches.codex = false

    await codexPane.restart()

    expect(takeRuntimeCodexAccountRestart(PANE_KEY)).toBeUndefined()
  })

  it('arms nothing when the write after its stop never starts the pane', async () => {
    const { runtime, restartCommand } = await runningCodexPane(true)

    expect(runtime.commandRun(restartCommand)?.stopBeforeWrite?.([OLD_PTY])).toBe(true)

    expect(takeRuntimeCodexAccountRestart(PANE_KEY)).toBeUndefined()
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

  it('resumes a hook-only Claude session even when the killed PTY clears hook rows before replacement starts', async () => {
    const claudePane = await runningCodexPane(true, null, {
      hookOnly: true,
      plainShellTab: true,
      hookAgent: 'claude'
    })
    claudePane.spawnLaunches.codex = false

    expect(
      claudePane.runtime.commandRun(claudePane.restartCommand)?.stopBeforeWrite?.([OLD_PTY])
    ).toBe(true)
    claudePane.bindPane(null)
    await claudePane.exitOld()
    await claudePane.runtime.startPane(claudePane.restartCommand, claudePane.pane)

    expect(claudePane.spawned.command).toContain(THREAD_ID)
  })

  it('relaunches Codex on the selected account in a plain shell tab with no hook or saved session', async () => {
    const shellCodexPane = await runningCodexPane(true, null, { plainShellTab: true })
    const restartWithAgent: WindowLayoutCommand = {
      ...shellCodexPane.restartCommand,
      launchAgent: 'codex'
    }

    expect(shellCodexPane.runtime.commandRun(restartWithAgent)?.stopBeforeWrite?.([OLD_PTY])).toBe(
      true
    )
    shellCodexPane.bindPane(null)
    await shellCodexPane.runtime.startPane(restartWithAgent, shellCodexPane.pane)

    expect(shellCodexPane.spawned.codexHome).toBe(shellCodexPane.homeB)
    expect(shellCodexPane.spawned.command).toMatch(/\bcodex\b/)
  })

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
