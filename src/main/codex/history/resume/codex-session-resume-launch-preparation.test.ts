import type * as FsPromises from 'node:fs/promises'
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
import { basename, dirname, join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { getDefaultSettings } from '#shared/orca-profiles/constants'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import { resolveCodexPaneLaunchAccount } from '../../configuration/homes/codex-pane-launch-account'
import { holdCodexRolloutForDeletion } from '../rollouts/codex-rollout-deletion-guard'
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

vi.mock('node:fs/promises', async (load) => {
  const fs = await load<typeof FsPromises>()
  return { ...fs, link: vi.fn(fs.link) }
})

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

  it.each(['saved', 'listed'])('keeps the account when the %s home is a link', async (side) => {
    const env = await setupSeededHomes({ automaticAccountSwitching: false })
    const alias = join(env.root, 'alias')
    await mkdir(alias)
    await symlink(join(env.root, 'codex-accounts'), join(alias, 'codex-accounts'), 'junction')
    const linked = join(alias, 'codex-accounts', 'acc-a', 'home')
    const listed = side === 'listed' ? linked : env.homeA
    const saved = side === 'saved' ? linked : env.homeA
    env.setSettings({
      codexManagedAccounts: env
        .getSettings()
        .codexManagedAccounts.map((a) => (a.id === 'acc-a' ? { ...a, managedHomePath: listed } : a))
    })
    const { prepareCodexSessionResumeForLaunch: prepare } =
      createCodexSessionResumeLaunchPreparation({
        getRuntimeHome: () => ({
          ...env.runtimeHome,
          getHostCodexHomePathsForSessionDiscovery: () => [listed]
        }),
        getSettings: env.getSettings
      })
    const launch = () =>
      prepare({
        providerSession: {
          key: 'session_id',
          id: THREAD_ID,
          transcriptPath: join(saved, 'sessions', DAY_REL)
        },
        target: { runtime: 'host' }
      })
    const expected = {
      outcome: 'resume',
      codexHomePath: listed,
      transcriptPath: join(listed, 'sessions', DAY_REL)
    }
    await rename(join(env.homeA, 'sessions'), join(env.systemHome, 'sessions'))
    await symlink(join(env.systemHome, 'sessions'), join(env.homeA, 'sessions'), 'junction')
    expect(await launch()).toMatchObject(expected)
    env.setSettings({ codexShareHistoryAcrossAccounts: false })
    await rm(join(env.homeA, 'sessions'))
    expect(await launch()).toMatchObject(expected)
    expect(await readFile(env.rolloutA, 'utf8')).toBe(ROLLOUT_BYTES)
    expect(await launch()).toMatchObject(expected)
  })

  it.runIf(process.platform === 'linux')(
    'uses System only for unsupported Linux links after unsharing',
    async () => {
      const env = await setupSeededHomes({
        automaticAccountSwitching: false,
        codexShareHistoryAcrossAccounts: false
      })
      await rename(join(env.homeA, 'sessions'), join(env.systemHome, 'sessions'))
      const { prepareCodexSessionResumeForLaunch: prepare } =
        createCodexSessionResumeLaunchPreparation({
          getRuntimeHome: () => env.runtimeHome,
          getSettings: env.getSettings
        })
      const launch = (code: string) => {
        const error = Object.assign(new Error(code), { code })
        vi.mocked(link).mockRejectedValueOnce(error).mockRejectedValueOnce(error)
        return prepare({
          providerSession: { key: 'session_id', id: THREAD_ID, transcriptPath: env.rolloutA },
          target: { runtime: 'host' }
        })
      }
      await expect(launch('EACCES')).rejects.toThrow(CODEX_RESUME_AUTH_UNAVAILABLE_MESSAGE)
      expect(await launch('EPERM')).toMatchObject({
        outcome: 'resume',
        codexHomePath: env.systemHome
      })
    }
  )

  it.each(['compressed', 'archived', 'blocked'])(
    'keeps the account after unsharing with %s history',
    async (kind) => {
      const env = await setupSeededHomes({
        automaticAccountSwitching: false,
        codexShareHistoryAcrossAccounts: false
      })
      const tail =
        kind === 'archived'
          ? join('archived_sessions', basename(DAY_REL))
          : join('sessions', DAY_REL + (kind === 'compressed' ? '.zst' : ''))
      const system = join(env.systemHome, tail)
      await mkdir(dirname(system), { recursive: true })
      await rename(env.rolloutA, system)

      const { prepareCodexSessionResumeForLaunch } = createCodexSessionResumeLaunchPreparation({
        getRuntimeHome: () => env.runtimeHome,
        getSettings: env.getSettings
      })
      const launch = () =>
        prepareCodexSessionResumeForLaunch({
          providerSession: { key: 'session_id', id: THREAD_ID, transcriptPath: env.rolloutA },
          target: { runtime: 'host' }
        })
      if (kind === 'blocked') {
        const release = await holdCodexRolloutForDeletion(system)
        try {
          await expect(launch()).rejects.toThrow(CODEX_RESUME_AUTH_UNAVAILABLE_MESSAGE)
        } finally {
          release()
        }
        return
      }
      expect(await launch()).toMatchObject({ outcome: 'resume', codexHomePath: env.homeA })
      expect(await readFile(join(env.homeA, tail), 'utf8')).toBe(ROLLOUT_BYTES)
    }
  )

  it('restores the missing account name after sharing stops and warns if both names are gone', async () => {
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
    expect(await prepare(args)).toMatchObject({
      outcome: 'resume',
      codexHomePath: env.homeA,
      transcriptPath: env.rolloutA
    })
    const { dev, ino } = await stat(systemPath, { bigint: true })
    expect(await stat(env.rolloutA, { bigint: true })).toMatchObject({ dev, ino })
    expect(await prepare({ ...args, useSelectedAccount: true })).toMatchObject({
      codexHomePath: env.homeA
    })
    await rm(env.rolloutA)
    await mkdir(env.rolloutA)
    const occupied = prepareCodexResumeHome(prepare, { ...args, launchAgent: 'codex' })!
    expect(await resolveCodexResumeLaunch(`codex resume ${THREAD_ID}`, occupied)).toMatchObject({
      droppedResumeArgv: true,
      notifyResumeUnavailable: true
    })
    env.setSettings({ codexShareHistoryAcrossAccounts: true })
    expect(await prepare(args)).toMatchObject({ outcome: 'fresh', claimedCodexProvenance: true })
    env.setSettings({ codexShareHistoryAcrossAccounts: false })
    await rm(env.rolloutA, { recursive: true })
    await rm(systemPath)
    const launch = prepareCodexResumeHome(prepare, { ...args, launchAgent: 'codex' })!
    expect(await resolveCodexResumeLaunch(`codex resume ${THREAD_ID}`, launch)).toMatchObject({
      codexResumeHome: null,
      droppedResumeArgv: true,
      notifyResumeUnavailable: true
    })
    env.setSettings({ automaticAccountSwitching: true })
    await expect(prepare({ ...args, useSelectedAccount: true })).rejects.toThrow(
      CODEX_RESUME_AUTH_UNAVAILABLE_MESSAGE
    )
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
