import {
  link,
  mkdir,
  mkdtemp,
  readFile,
  rename,
  rm,
  stat,
  symlink,
  writeFile
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { buildAiVaultLocalResumeStartup } from '#shared/ai-vault/resume/ai-vault-resume-startup'
import { beginPtySpawn } from '../../../ipc/pty/spawn/spawn-begin'
import { createRuntimePtySpawnState } from '../../../ipc/pty/runtime/spawn-state'
import { resetTerminalPaneAccountRegistryForTests } from '../../../pty/pane/terminal-pane-account-registry'
import { getDefaultSettings } from '#shared/orca-profiles/constants'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import { resolveCodexPaneLaunchAccount } from '../../configuration/homes/codex-pane-launch-account'
import * as writerLocks from '../shared-store/codex-thread-writer-locks'
import { CODEX_RESUME_AUTH_UNAVAILABLE_MESSAGE } from '../../../pty/host-env/codex-home'
import {
  prepareCodexResumeHome,
  resolveCodexResumeLaunch
} from '../../../pty/host-env/codex-resume'
import { prepareWindowsCodexAccountRestart } from '../../../pty/host-env/codex-restart-runtime'
import { createCodexSessionResumeLaunchPreparation } from './codex-session-resume-launch-preparation'
import { resolveCodexHostHomeOwner } from './codex-resume-account-eligibility'
import { getOrcaManagedCodexHomePath } from '../../configuration/homes/codex-home-paths'

const THREAD_ID = '00000000-0000-4000-8000-000000001490'
const DAY_REL = join('2026', '12', '14', `rollout-2026-12-14T00-00-00-${THREAD_ID}.jsonl`)
const ROLLOUT_BYTES = `{"type":"session_meta","payload":{"id":"${THREAD_ID}"}}\n`
const NOW = 1_797_000_000_000

const dirsToClean: string[] = []

afterEach(async () => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  while (dirsToClean.length > 0) {
    await rm(dirsToClean.pop()!, { recursive: true, force: true })
  }
})

async function setupSeededHomes(overrides: Partial<GlobalSettings> = {}) {
  const root = await mkdtemp(join(tmpdir(), 'orca-r1490-'))
  dirsToClean.push(root)
  vi.stubEnv('ORCA_USER_DATA_PATH', root)
  // Preparing a home installs its hooks, whose scripts live in ~/.orca.
  vi.stubEnv('HOME', root)
  vi.stubEnv('USERPROFILE', root)
  const systemHome = join(root, '.codex')
  const homeA = join(root, 'codex-accounts', 'acc-a', 'home')
  const homeB = join(root, 'account-b')
  const homeC = join(root, 'account-c')
  vi.stubEnv('CODEX_HOME', systemHome)
  await Promise.all([systemHome, homeA, homeB, homeC].map((h) => mkdir(h, { recursive: true })))
  const rolloutA = join(homeA, 'sessions', DAY_REL)
  await mkdir(join(homeA, 'sessions', '2026', '12', '14'), { recursive: true })
  await writeFile(rolloutA, ROLLOUT_BYTES)
  const accounts = [
    {
      id: 'acc-a',
      email: 'a@example.test',
      managedHomePath: homeA,
      createdAt: 1,
      updatedAt: 1,
      lastAuthenticatedAt: 100
    },
    {
      id: 'acc-b',
      email: 'b@example.test',
      managedHomePath: homeB,
      createdAt: 2,
      updatedAt: 2,
      lastAuthenticatedAt: 100
    },
    {
      id: 'acc-c',
      email: 'c@example.test',
      managedHomePath: homeC,
      createdAt: 3,
      updatedAt: 3,
      lastAuthenticatedAt: 100
    }
  ]
  let settings: GlobalSettings = {
    ...getDefaultSettings(root),
    automaticAccountSwitching: true,
    codexShareHistoryAcrossAccounts: true,
    activeCodexManagedAccountId: 'acc-b',
    activeCodexManagedAccountIdsByRuntime: { host: 'acc-b', wsl: {} },
    codexManagedAccounts: accounts,
    ...overrides
  }
  const selectedHome = () => {
    const id =
      settings.activeCodexManagedAccountIdsByRuntime?.host ?? settings.activeCodexManagedAccountId
    return id ? (accounts.find((a) => a.id === id)?.managedHomePath ?? null) : null
  }
  const runtimeHome = {
    getHostCodexHomePathsForSessionDiscovery: () => [homeA, homeB, homeC],
    getRetainedHostCodexHookHomePaths: () => [homeA],
    isHostSystemDefaultRealHomeSelected: () => selectedHome() === null,
    prepareAccountHistoryForPinnedHome: async () => {},
    resolveSelectedHostAccountCodexHomePathForResume: selectedHome
  }
  return {
    root,
    systemHome,
    homeA,
    homeB,
    homeC,
    rolloutA,
    getSettings: () => settings,
    setSettings: (patch: Partial<GlobalSettings>) => {
      settings = { ...settings, ...patch }
    },
    runtimeHome
  }
}

describe('R1490 real-start Codex resume routing', () => {
  it('restores a shared system rollout only for its recorded Codex terminal', async () => {
    const env = await setupSeededHomes({ automaticAccountSwitching: false })
    const system = join(env.systemHome, 'sessions')
    await rename(join(env.homeA, 'sessions'), system)
    await symlink(system, join(env.homeB, 'sessions'), 'junction')
    await symlink(system, join(env.homeC, 'sessions'), 'junction')
    const { prepareCodexSessionResumeForLaunch: prepare } =
      createCodexSessionResumeLaunchPreparation({
        getRuntimeHome: () => env.runtimeHome,
        getSettings: env.getSettings
      })
    const systemPath = join(system, DAY_REL)
    const leafId = '11111111-1111-4111-8111-111111111111'
    const paneKey = `t1:${leafId}`
    const history = buildAiVaultLocalResumeStartup({
      session: { agent: 'codex', sessionId: THREAD_ID, codexHome: env.homeB, cwd: env.root },
      host: { platform: process.platform, codexHome: env.homeB, liveShell: undefined },
      settings: env.getSettings(),
      embedCwd: false
    })
    const target = { runtime: 'host' } as const
    const prepared = prepareCodexResumeHome(prepare, {
      launchAgent: 'codex',
      providerSession: history.providerSession,
      target
    })!
    const launched = await resolveCodexResumeLaunch(history.command, prepared)
    expect(launched.codexResumeHome?.codexHomePath).toBe(env.homeB)
    const route = resolveCodexPaneLaunchAccount({
      pinnedByResume: true,
      launchCodexHomePath: launched.codexResumeHome!.codexHomePath,
      systemCodexHomePath: env.systemHome,
      settings: env.getSettings(),
      target
    })
    const row = {
      provider: 'codex',
      paneKey,
      incarnationId: 'old',
      sessionId: launched.providerSession!.id,
      accountId: route!.accountId
    }
    env.setSettings({ activeCodexManagedAccountIdsByRuntime: { host: 'acc-c', wsl: {} } })
    const panes = {
      history: row,
      system: { ...row, accountId: null },
      reused: { ...row, incarnationId: 'other' },
      changed: { ...row, sessionId: 'other' },
      private: { ...row, accountId: 'acc-a' }
    }
    const registry = join(env.root, 'terminal-pane-accounts.json')
    resetTerminalPaneAccountRegistryForTests()
    const resume = async (ptyId: string, transcriptPath = systemPath) => {
      const deps = {
        getLocalPtyStartupPromise: () => undefined,
        resolvePtySpawnStartupCwd: () => env.root,
        store: {
          getWorkspaceSession: () => ({
            tabsByWorktree: { w: [{ id: 't1', worktreeId: 'w' }] },
            terminalLayoutsByTabId: { t1: { ptyIdsByLeafId: { [leafId]: ptyId } } },
            terminalPtyIncarnationsByPaneKey: { [paneKey]: 'old' }
          })
        }
      }
      const ctx = createRuntimePtySpawnState(
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only beginPtySpawn runs against this saved workspace.
        deps as unknown as Parameters<typeof createRuntimePtySpawnState>[0],
        {
          cols: 80,
          rows: 24,
          tabId: 't1',
          leafId,
          worktreeId: 'w',
          launchAgent: 'codex',
          resumeOrigin: 'saved',
          resumeProviderSession: { key: 'session_id', id: THREAD_ID, transcriptPath }
        }
      )
      await beginPtySpawn(ctx)
      const launch = prepareCodexResumeHome(prepare, {
        launchAgent: 'codex',
        providerSession: ctx.args.resumeProviderSession,
        target: { runtime: 'host' },
        savedCodexAccountId: ctx.savedCodexAccountId
      })!
      return (await resolveCodexResumeLaunch(`codex resume ${THREAD_ID}`, launch)).codexResumeHome
    }
    await mkdir(registry)
    expect(await resume('history')).toMatchObject({ codexHomePath: env.systemHome })
    await rename(registry, join(env.root, 'unreadable-registry'))
    await writeFile(registry, JSON.stringify({ panes }))
    expect(await resume('history')).toMatchObject({
      codexHomePath: env.homeB,
      transcriptPath: join(env.homeB, 'sessions', DAY_REL)
    })
    for (const id of ['system', 'reused', 'changed', 'missing']) {
      expect(await resume(id)).toMatchObject({ codexHomePath: env.systemHome })
    }
    expect(await resume('history', join(env.homeC, 'sessions', DAY_REL))).toMatchObject({
      codexHomePath: env.homeC
    })
    await mkdir(join(env.homeA, 'sessions', '2026', '12', '14'), { recursive: true })
    await writeFile(env.rolloutA, ROLLOUT_BYTES)
    expect(await resume('private')).toMatchObject({ codexHomePath: env.systemHome })
    env.setSettings({ automaticAccountSwitching: true })
    expect(await resume('history')).toMatchObject({ codexHomePath: env.homeC })
    resetTerminalPaneAccountRegistryForTests()
  })

  it('refuses a removed account on wake but moves shared history on explicit Restart', async () => {
    const env = await setupSeededHomes({ automaticAccountSwitching: false })
    await rename(join(env.homeA, 'sessions'), join(env.systemHome, 'sessions'))
    await symlink(join(env.systemHome, 'sessions'), join(env.homeA, 'sessions'), 'junction')
    env.setSettings({
      codexManagedAccounts: env.getSettings().codexManagedAccounts.filter((a) => a.id !== 'acc-a')
    })
    const { prepareCodexSessionResumeForLaunch: prepare } =
      createCodexSessionResumeLaunchPreparation({
        getRuntimeHome: () => ({
          ...env.runtimeHome,
          getHostCodexHomePathsForSessionDiscovery: () => [env.homeB, env.homeC]
        }),
        getSettings: env.getSettings
      })
    const args = {
      providerSession: { key: 'session_id', id: THREAD_ID, transcriptPath: env.rolloutA },
      target: { runtime: 'host' }
    } as const
    await expect(prepare(args)).rejects.toThrow(CODEX_RESUME_AUTH_UNAVAILABLE_MESSAGE)
    expect(await prepare({ ...args, useSelectedAccount: true })).toMatchObject({
      outcome: 'resume',
      codexHomePath: env.homeB
    })
    env.setSettings({ automaticAccountSwitching: true })
    expect(await prepare(args)).toMatchObject({ outcome: 'resume', codexHomePath: env.homeB })
  })

  it('recognizes a saved account through a linked data folder', async () => {
    const env = await setupSeededHomes({ automaticAccountSwitching: false })
    const alias = join(env.root, 'alias')
    await mkdir(alias)
    await symlink(join(env.root, 'codex-accounts'), join(alias, 'codex-accounts'), 'junction')
    const { prepareCodexSessionResumeForLaunch: prepare } =
      createCodexSessionResumeLaunchPreparation({
        getRuntimeHome: () => ({
          ...env.runtimeHome,
          getHostCodexHomePathsForSessionDiscovery: () => [
            join(alias, 'codex-accounts', 'acc-a', 'home')
          ]
        }),
        getSettings: env.getSettings
      })
    const linkedHome = join(alias, 'codex-accounts', 'acc-a', 'home')
    env.setSettings({
      codexManagedAccounts: env
        .getSettings()
        .codexManagedAccounts.map((a) =>
          a.id === 'acc-a' ? { ...a, managedHomePath: linkedHome } : a
        )
    })
    expect(
      await prepare({
        providerSession: { key: 'session_id', id: THREAD_ID, transcriptPath: env.rolloutA },
        target: { runtime: 'host' }
      })
    ).toMatchObject({ outcome: 'resume', codexHomePath: linkedHome })
  })

  it('uses the system rollout when the private copy is missing', async () => {
    const env = await setupSeededHomes({ automaticAccountSwitching: false })
    const systemPath = join(env.systemHome, 'sessions', DAY_REL)
    await mkdir(join(env.systemHome, 'sessions', '2026', '12', '14'), { recursive: true })
    await writeFile(systemPath, ROLLOUT_BYTES)
    await rm(env.rolloutA)
    const { prepareCodexSessionResumeForLaunch: prepare } =
      createCodexSessionResumeLaunchPreparation({
        getRuntimeHome: () => env.runtimeHome,
        getSettings: env.getSettings
      })
    const args = {
      providerSession: { key: 'session_id', id: THREAD_ID, transcriptPath: env.rolloutA },
      target: { runtime: 'host' }
    } as const
    expect(await prepare(args)).toMatchObject({ outcome: 'resume', transcriptPath: systemPath })
    env.setSettings({ codexShareHistoryAcrossAccounts: false })
    expect(await prepare(args)).toMatchObject({ outcome: 'resume', transcriptPath: systemPath })
  })

  it('does not seed a discovered path on an ID-only History launch', async () => {
    const env = await setupSeededHomes({ automaticAccountSwitching: false })
    const { prepareCodexSessionResumeForLaunch: prepare } =
      createCodexSessionResumeLaunchPreparation({
        getRuntimeHome: () => env.runtimeHome,
        getSettings: env.getSettings
      })
    const launch = prepareCodexResumeHome(prepare, {
      launchAgent: 'codex',
      providerSession: { key: 'session_id', id: THREAD_ID },
      target: { runtime: 'host' }
    })!
    const result = await resolveCodexResumeLaunch(`codex resume ${THREAD_ID}`, launch)
    expect(result.codexResumeHome?.transcriptPath).toBe(env.rolloutA)
    expect(result.providerSession?.transcriptPath).toBeUndefined()
  })

  it('moves unbridged, bridged, and healthy-origin rollouts to the eligible selected home with exact bytes', async () => {
    const env = await setupSeededHomes({ pausedAccounts: { codex: ['acc-a'] } })
    const cachedAccountUsage = vi.fn(() => new Map())
    const { prepareCodexSessionResumeForLaunch } = createCodexSessionResumeLaunchPreparation({
      getRuntimeHome: () => env.runtimeHome,
      getSettings: env.getSettings,
      getRateLimits: () => ({ cachedAccountUsage }),
      now: () => NOW
    })

    // Unbridged paused source A -> moves to eligible selected B.
    const moved = await prepareCodexSessionResumeForLaunch({
      providerSession: { key: 'session_id', id: THREAD_ID, transcriptPath: env.rolloutA },
      target: { runtime: 'host' }
    })
    expect(moved).toMatchObject({ outcome: 'resume', codexHomePath: env.homeB })
    const rolloutB = join(env.homeB, 'sessions', DAY_REL)
    expect(await readFile(rolloutB, 'utf8')).toBe(ROLLOUT_BYTES)
    expect(
      resolveCodexPaneLaunchAccount({
        pinnedByResume: true,
        launchCodexHomePath: env.homeB,
        systemCodexHomePath: env.systemHome,
        settings: env.getSettings(),
        target: { runtime: 'host' }
      })
    ).toEqual({ selectionKey: 'host', accountId: 'acc-b', homeRoute: 'account-home' })

    // Healthy/recovered source A + bridged alias -> still follows current C on real start.
    env.setSettings({
      pausedAccounts: {},
      activeCodexManagedAccountId: 'acc-c',
      activeCodexManagedAccountIdsByRuntime: { host: 'acc-c', wsl: {} }
    })
    const bridged = join(
      env.homeA,
      'sessions',
      '2026',
      '12',
      '14',
      `rollout-2026-12-14T00-00-01-${THREAD_ID}.jsonl`
    )
    await link(env.rolloutA, bridged)
    const movedToC = await prepareCodexSessionResumeForLaunch({
      providerSession: { key: 'session_id', id: THREAD_ID, transcriptPath: bridged },
      target: { runtime: 'host' }
    })
    expect(movedToC).toMatchObject({ outcome: 'resume', codexHomePath: env.homeC })
    expect(
      await readFile(
        join(
          env.homeC,
          'sessions',
          '2026',
          '12',
          '14',
          `rollout-2026-12-14T00-00-01-${THREAD_ID}.jsonl`
        ),
        'utf8'
      )
    ).toBe(ROLLOUT_BYTES)
    expect(cachedAccountUsage).toHaveBeenCalledWith('codex', true)
  })

  it('advances a blocked current selection once when a successor exists, and refuses when none can commit', async () => {
    const env = await setupSeededHomes({
      accountCooldowns: { codex: { 'acc-b': NOW + 60_000 } }
    })
    const advanceBlockedSelection = vi.fn(async () => {
      env.setSettings({
        activeCodexManagedAccountId: 'acc-c',
        activeCodexManagedAccountIdsByRuntime: { host: 'acc-c', wsl: {} }
      })
      return true
    })
    const { prepareCodexSessionResumeForLaunch } = createCodexSessionResumeLaunchPreparation({
      getRuntimeHome: () => env.runtimeHome,
      getSettings: env.getSettings,
      advanceBlockedSelection,
      now: () => NOW
    })

    const advanced = await prepareCodexSessionResumeForLaunch({
      providerSession: { key: 'session_id', id: THREAD_ID, transcriptPath: env.rolloutA },
      target: { runtime: 'host' }
    })
    expect(advanceBlockedSelection).toHaveBeenCalledTimes(1)
    expect(advanced).toMatchObject({ outcome: 'resume', codexHomePath: env.homeC })

    // No eligible successor -> refuses before dispatch instead of starting fresh.
    env.setSettings({
      accountCooldowns: { codex: { 'acc-b': NOW + 60_000, 'acc-c': NOW + 60_000 } }
    })
    const noopAdvance = vi.fn(async () => false)
    const blockedPrep = createCodexSessionResumeLaunchPreparation({
      getRuntimeHome: () => env.runtimeHome,
      getSettings: env.getSettings,
      advanceBlockedSelection: noopAdvance,
      now: () => NOW
    })
    await expect(
      blockedPrep.prepareCodexSessionResumeForLaunch({
        providerSession: { key: 'session_id', id: THREAD_ID, transcriptPath: env.rolloutA },
        target: { runtime: 'host' }
      })
    ).rejects.toThrow(CODEX_RESUME_AUTH_UNAVAILABLE_MESSAGE)
    expect(noopAdvance).toHaveBeenCalledTimes(1)
  })

  it('respects sharing-off/private-history: allows eligible origin without copying, refuses blocked origin without copying', async () => {
    const env = await setupSeededHomes({ codexShareHistoryAcrossAccounts: false })
    const { prepareCodexSessionResumeForLaunch } = createCodexSessionResumeLaunchPreparation({
      getRuntimeHome: () => env.runtimeHome,
      getSettings: env.getSettings,
      now: () => NOW
    })

    // Eligible origin A stays on A; nothing is copied into selected B.
    const eligible = await prepareCodexSessionResumeForLaunch({
      providerSession: { key: 'session_id', id: THREAD_ID, transcriptPath: env.rolloutA },
      target: { runtime: 'host' }
    })
    expect(eligible).toMatchObject({ outcome: 'resume', codexHomePath: env.homeA })
    await expect(stat(join(env.homeB, 'sessions', DAY_REL))).rejects.toThrow()

    // Blocked origin A with sharing off refuses rather than copying across isolated homes.
    env.setSettings({ pausedAccounts: { codex: ['acc-a'] } })
    await expect(
      prepareCodexSessionResumeForLaunch({
        providerSession: { key: 'session_id', id: THREAD_ID, transcriptPath: env.rolloutA },
        target: { runtime: 'host' }
      })
    ).rejects.toThrow(CODEX_RESUME_AUTH_UNAVAILABLE_MESSAGE)
    await expect(stat(join(env.homeB, 'sessions', DAY_REL))).rejects.toThrow()

    // Turning sharing off mid-await while advancing blocked selection refuses without copying.
    env.setSettings({
      codexShareHistoryAcrossAccounts: true,
      pausedAccounts: {},
      accountCooldowns: { codex: { 'acc-b': NOW + 60_000 } }
    })
    const midTogglePrep = createCodexSessionResumeLaunchPreparation({
      getRuntimeHome: () => env.runtimeHome,
      getSettings: env.getSettings,
      advanceBlockedSelection: async () => {
        env.setSettings({
          codexShareHistoryAcrossAccounts: false,
          activeCodexManagedAccountId: 'acc-c',
          activeCodexManagedAccountIdsByRuntime: { host: 'acc-c', wsl: {} }
        })
        return true
      },
      now: () => NOW
    })
    await expect(
      midTogglePrep.prepareCodexSessionResumeForLaunch({
        providerSession: { key: 'session_id', id: THREAD_ID, transcriptPath: env.rolloutA },
        target: { runtime: 'host' }
      })
    ).rejects.toThrow(CODEX_RESUME_AUTH_UNAVAILABLE_MESSAGE)
    await expect(stat(join(env.homeC, 'sessions', DAY_REL))).rejects.toThrow()

    // Missing rollout on ordinary open falls back to fresh; explicit account move refuses.
    const missingPath = join(env.homeA, 'sessions', '2026', '12', '14', 'rollout-missing.jsonl')
    env.setSettings({
      codexShareHistoryAcrossAccounts: true,
      accountCooldowns: {},
      activeCodexManagedAccountId: 'acc-b',
      activeCodexManagedAccountIdsByRuntime: { host: 'acc-b', wsl: {} }
    })
    expect(
      await prepareCodexSessionResumeForLaunch({
        providerSession: { key: 'session_id', id: THREAD_ID, transcriptPath: missingPath },
        target: { runtime: 'host' }
      })
    ).toEqual({ outcome: 'fresh', claimedCodexProvenance: true })
    await expect(
      prepareCodexSessionResumeForLaunch({
        providerSession: { key: 'session_id', id: THREAD_ID, transcriptPath: missingPath },
        target: { runtime: 'host' },
        useSelectedAccount: true
      })
    ).rejects.toThrow(CODEX_RESUME_AUTH_UNAVAILABLE_MESSAGE)

    // Legacy shared runtime home resolves owner from selected host account, not unknown.
    expect(
      resolveCodexHostHomeOwner(getOrcaManagedCodexHomePath(), env.systemHome, env.getSettings())
    ).toBe('acc-b')
  })

  it('catches selection drift in validateDispatch, rejects divergent target history, preserves automatic-off and WSL bypass', async () => {
    const env = await setupSeededHomes()
    const { prepareCodexSessionResumeForLaunch } = createCodexSessionResumeLaunchPreparation({
      getRuntimeHome: () => env.runtimeHome,
      getSettings: env.getSettings,
      now: () => NOW
    })

    const prepared = await prepareCodexSessionResumeForLaunch({
      providerSession: { key: 'session_id', id: THREAD_ID, transcriptPath: env.rolloutA },
      target: { runtime: 'host' }
    })
    expect(prepared?.outcome).toBe('resume')
    if (prepared?.outcome === 'resume') {
      // Manual switch before dispatch -> validateDispatch refuses synchronously.
      env.setSettings({
        activeCodexManagedAccountId: 'acc-c',
        activeCodexManagedAccountIdsByRuntime: { host: 'acc-c', wsl: {} }
      })
      expect(() => prepared.validateDispatch?.(env.homeB)).toThrow(
        CODEX_RESUME_AUTH_UNAVAILABLE_MESSAGE
      )
    }

    // Divergent target rollout is never overwritten.
    const divergentC = join(env.homeC, 'sessions', DAY_REL)
    await mkdir(join(env.homeC, 'sessions', '2026', '12', '14'), { recursive: true })
    await writeFile(divergentC, '{"divergent":true}\n')
    await expect(
      prepareCodexSessionResumeForLaunch({
        providerSession: { key: 'session_id', id: THREAD_ID, transcriptPath: env.rolloutA },
        target: { runtime: 'host' }
      })
    ).rejects.toThrow('different rollout')
    expect(await readFile(divergentC, 'utf8')).toBe('{"divergent":true}\n')

    // WSL bypasses host resume preparation.
    expect(
      await prepareCodexSessionResumeForLaunch({
        providerSession: { key: 'session_id', id: THREAD_ID, transcriptPath: env.rolloutA },
        target: { runtime: 'wsl', wslDistro: 'Ubuntu' }
      })
    ).toBeNull()

    // Automatic switching off preserves origin home even when paused.
    env.setSettings({
      automaticAccountSwitching: false,
      pausedAccounts: { codex: ['acc-a'] },
      activeCodexManagedAccountId: 'acc-b',
      activeCodexManagedAccountIdsByRuntime: { host: 'acc-b', wsl: {} }
    })
    const manual = await prepareCodexSessionResumeForLaunch({
      providerSession: { key: 'session_id', id: THREAD_ID, transcriptPath: env.rolloutA },
      target: { runtime: 'host' }
    })
    expect(manual).toMatchObject({ outcome: 'resume', codexHomePath: env.homeA })
  })

  it('refuses blocked Windows old-home fallback after stop so failedStart preserves the saved thread', async () => {
    const env = await setupSeededHomes({ pausedAccounts: { codex: ['acc-a'] } })
    const realPlatform = process.platform
    vi.spyOn(writerLocks, 'startCodexThreadLockProbe')
      .mockResolvedValueOnce({ answer: 'held' })
      .mockResolvedValueOnce(null)
    await mkdir(join(env.homeA, writerLocks.WRITER_LOCKS), { recursive: true })
    const { prepareCodexSessionResumeForLaunch } = createCodexSessionResumeLaunchPreparation({
      getRuntimeHome: () => env.runtimeHome,
      getSettings: env.getSettings,
      now: () => NOW
    })
    let stopped = false
    try {
      Object.defineProperty(process, 'platform', { configurable: true, value: 'win32' })
      await expect(
        prepareWindowsCodexAccountRestart({
          replacesPtyId: 'pty-old',
          resumeProviderSession: { key: 'session_id', id: THREAD_ID, transcriptPath: env.rolloutA },
          command: `codex resume ${THREAD_ID}`,
          shareHistoryAcrossAccounts: true,
          prepareCodexResumeHome: (args) =>
            prepareCodexResumeHome(prepareCodexSessionResumeForLaunch, args),
          stop: async () => {
            stopped = true
          },
          hasStopResult: () => stopped
        })
      ).rejects.toThrow(CODEX_RESUME_AUTH_UNAVAILABLE_MESSAGE)
      expect(stopped).toBe(true)
    } finally {
      Object.defineProperty(process, 'platform', { configurable: true, value: realPlatform })
    }
  })
})
