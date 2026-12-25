import {
  link,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  stat,
  symlink,
  writeFile
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { getDefaultSettings } from '../../../../shared/orca-profiles/constants'
import { HOST_SYSTEM_DEFAULT_USAGE_IDS } from '../../../../shared/agent-accounts/host-system-default-usage'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import { resolveCodexPaneLaunchAccount } from '../../configuration/homes/codex-pane-launch-account'
import * as writerLocks from '../shared-store/codex-thread-writer-locks'
import { legacyCopyLocks } from '../bridges/codex-legacy-session-copy-lock-holder'
import { CODEX_RESUME_AUTH_UNAVAILABLE_MESSAGE } from '../../../ipc/pty/host-env/codex-home'
import {
  CODEX_WINDOWS_RESTART_UNAVAILABLE,
  prepareCodexResumeHome
} from '../../../ipc/pty/host-env/codex-resume'
import { prepareWindowsCodexAccountRestart } from '../../../ipc/pty/host-env/codex-restart-runtime'
import { createCodexSessionResumeLaunchPreparation } from './codex-session-resume-launch-preparation'
import {
  isCodexHostAccountBlocked,
  resolveCodexHostHomeOwner
} from './codex-resume-account-eligibility'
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

async function setupSeededHomes(
  overrides: Partial<GlobalSettings> = {},
  options: { linkWriterLocks?: boolean } = {}
) {
  const root = await mkdtemp(join(tmpdir(), 'orca-r1490-'))
  dirsToClean.push(root)
  vi.stubEnv('ORCA_USER_DATA_PATH', root)
  // Preparing a home installs its hooks, whose scripts live in ~/.orca.
  vi.stubEnv('HOME', root)
  vi.stubEnv('USERPROFILE', root)
  const systemHome = join(root, 'system-codex')
  const homeA = join(root, 'account-a')
  const homeB = join(root, 'account-b')
  const homeC = join(root, 'account-c')
  vi.stubEnv('CODEX_HOME', systemHome)
  await Promise.all([systemHome, homeA, homeB, homeC].map((h) => mkdir(h, { recursive: true })))
  const storeLocks = join(systemHome, writerLocks.WRITER_LOCKS)
  await mkdir(storeLocks, { recursive: true })
  const lockLinkType = process.platform === 'win32' ? 'junction' : 'dir'
  await Promise.all(
    [homeA, homeB, homeC].map((home) =>
      options.linkWriterLocks === false
        ? mkdir(join(home, writerLocks.WRITER_LOCKS), { recursive: true })
        : symlink(storeLocks, join(home, writerLocks.WRITER_LOCKS), lockLinkType)
    )
  )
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
    storeLocks,
    getSettings: () => settings,
    setSettings: (patch: Partial<GlobalSettings>) => {
      settings = { ...settings, ...patch }
    },
    runtimeHome
  }
}

describe('R1490 real-start Codex resume routing', () => {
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

  it('uses homes captured before exit for a certified Windows layout account move', async () => {
    const env = await setupSeededHomes()
    vi.spyOn(writerLocks, 'startCodexThreadLockProbe')
      .mockResolvedValueOnce({ answer: 'idle' })
      .mockResolvedValueOnce({ answer: 'idle' })
    const releaseHold = vi.fn(async () => {})
    const holdLock = vi
      .spyOn(writerLocks, 'holdThreadLockFolders')
      .mockResolvedValue({ stillHeld: () => true, release: releaseHold })
    const { prepareCodexSessionResumeForLaunch } = createCodexSessionResumeLaunchPreparation({
      getRuntimeHome: () => ({
        ...env.runtimeHome,
        // The stopped pane's registry record is gone before its replacement prepares.
        getRetainedHostCodexHookHomePaths: () => []
      }),
      getSettings: env.getSettings,
      now: () => NOW
    })
    let stopped = 0
    const realPlatform = process.platform
    try {
      Object.defineProperty(process, 'platform', { configurable: true, value: 'win32' })
      const prepared = await prepareCodexSessionResumeForLaunch({
        providerSession: { key: 'session_id', id: THREAD_ID, transcriptPath: env.rolloutA },
        target: { runtime: 'host' },
        useSelectedAccount: true,
        accountRestart: {
          ptyId: 'pty-old',
          homeRoute: 'account-home',
          originalHomePaths: [env.homeA],
          certifiedExited: true,
          stop: async () => {
            stopped += 1
          }
        }
      })
      expect(prepared).toMatchObject({ outcome: 'resume', codexHomePath: env.homeB })
      expect(stopped).toBe(1)
      expect(holdLock).toHaveBeenCalledWith([await realpath(env.storeLocks)], undefined, [
        THREAD_ID
      ])
      expect(prepared?.outcome === 'resume' && prepared.releaseWindowsWriterHold).toBeTypeOf(
        'function'
      )
      if (prepared?.outcome === 'resume') {
        await prepared.releaseWindowsWriterHold?.()
      }
      expect(releaseHold).toHaveBeenCalledTimes(1)
    } finally {
      Object.defineProperty(process, 'platform', { configurable: true, value: realPlatform })
    }
  })

  it('binds an automatic Windows account restart to the destination selected before its writer probe', async () => {
    const env = await setupSeededHomes()
    vi.spyOn(writerLocks, 'startCodexThreadLockProbe')
      .mockResolvedValueOnce({ answer: 'idle' })
      .mockResolvedValueOnce({ answer: 'idle' })
    const releaseHold = vi.fn(async () => {})
    const holdLock = vi
      .spyOn(writerLocks, 'holdThreadLockFolders')
      .mockResolvedValue({ stillHeld: () => true, release: releaseHold })
    const { prepareCodexSessionResumeForLaunch } = createCodexSessionResumeLaunchPreparation({
      getRuntimeHome: () => env.runtimeHome,
      getSettings: env.getSettings,
      now: () => NOW
    })
    let stopped = 0
    const realPlatform = process.platform
    try {
      Object.defineProperty(process, 'platform', { configurable: true, value: 'win32' })
      await expect(
        prepareCodexSessionResumeForLaunch({
          providerSession: { key: 'session_id', id: THREAD_ID, transcriptPath: env.rolloutA },
          target: { runtime: 'host' },
          useSelectedAccount: true,
          accountRestart: {
            ptyId: 'pty-old',
            homeRoute: 'account-home',
            originalHomePaths: [env.homeA],
            allowIdlePreStopCheck: true,
            stop: async () => {
              stopped += 1
              env.setSettings({
                activeCodexManagedAccountId: 'acc-c',
                activeCodexManagedAccountIdsByRuntime: { host: 'acc-c', wsl: {} }
              })
            }
          }
        })
      ).rejects.toThrow(CODEX_RESUME_AUTH_UNAVAILABLE_MESSAGE)
      expect(stopped).toBe(1)
      expect(holdLock).toHaveBeenCalledWith([await realpath(env.storeLocks)], undefined, [
        THREAD_ID
      ])
      expect(releaseHold).toHaveBeenCalledTimes(1)
      await expect(stat(join(env.homeC, 'sessions', DAY_REL))).rejects.toThrow()
    } finally {
      Object.defineProperty(process, 'platform', { configurable: true, value: realPlatform })
    }
  })

  it('does not keep the abandoned destination expectation when a post-stop fallback stays on the old account', async () => {
    const env = await setupSeededHomes()
    vi.spyOn(writerLocks, 'startCodexThreadLockProbe')
      .mockResolvedValueOnce({ answer: 'held' })
      .mockResolvedValueOnce(null)
    const { prepareCodexSessionResumeForLaunch } = createCodexSessionResumeLaunchPreparation({
      getRuntimeHome: () => env.runtimeHome,
      getSettings: env.getSettings,
      now: () => NOW
    })
    const realPlatform = process.platform
    try {
      Object.defineProperty(process, 'platform', { configurable: true, value: 'win32' })
      const prepared = await prepareCodexSessionResumeForLaunch({
        providerSession: { key: 'session_id', id: THREAD_ID, transcriptPath: env.rolloutA },
        target: { runtime: 'host' },
        useSelectedAccount: true,
        accountRestart: {
          ptyId: 'pty-old',
          homeRoute: 'account-home',
          originalHomePaths: [env.homeA],
          stop: async () => {
            env.setSettings({
              activeCodexManagedAccountId: 'acc-c',
              activeCodexManagedAccountIdsByRuntime: { host: 'acc-c', wsl: {} }
            })
          }
        }
      })
      expect(prepared).toMatchObject({
        outcome: 'resume',
        codexHomePath: env.homeA,
        windowsRestartKeptOldAccount: true
      })
      if (prepared?.outcome === 'resume') {
        expect(() => prepared.validateDispatch?.(env.homeA)).not.toThrow()
      }
    } finally {
      Object.defineProperty(process, 'platform', { configurable: true, value: realPlatform })
    }
  })

  it('refuses blocked Windows old-home fallback after stop so failedStart preserves the saved thread', async () => {
    const env = await setupSeededHomes({ pausedAccounts: { codex: ['acc-a'] } })
    const realPlatform = process.platform
    vi.spyOn(writerLocks, 'startCodexThreadLockProbe')
      .mockResolvedValueOnce({ answer: 'held' })
      .mockResolvedValueOnce(null)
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

  it('declines a Windows account move when destination writer locks are separate', async () => {
    const env = await setupSeededHomes({}, { linkWriterLocks: false })
    vi.spyOn(writerLocks, 'startCodexThreadLockProbe').mockResolvedValueOnce({ answer: 'idle' })
    const holdLock = vi.spyOn(writerLocks, 'holdThreadLockFolders')
    const { prepareCodexSessionResumeForLaunch } = createCodexSessionResumeLaunchPreparation({
      getRuntimeHome: () => env.runtimeHome,
      getSettings: env.getSettings,
      now: () => NOW
    })
    let stopped = 0
    const realPlatform = process.platform
    try {
      Object.defineProperty(process, 'platform', { configurable: true, value: 'win32' })
      await expect(
        prepareCodexSessionResumeForLaunch({
          providerSession: { key: 'session_id', id: THREAD_ID, transcriptPath: env.rolloutA },
          target: { runtime: 'host' },
          useSelectedAccount: true,
          accountRestart: {
            ptyId: 'pty-old',
            homeRoute: 'account-home',
            originalHomePaths: [env.homeA],
            certifiedExited: true,
            stop: async () => {
              stopped += 1
            }
          }
        })
      ).rejects.toThrow(CODEX_WINDOWS_RESTART_UNAVAILABLE)
      expect(stopped).toBe(1)
      expect(holdLock).not.toHaveBeenCalled()
      await expect(stat(join(env.homeB, 'sessions', DAY_REL))).rejects.toThrow()
    } finally {
      Object.defineProperty(process, 'platform', { configurable: true, value: realPlatform })
    }
  })

  it('declines publishing a legacy copy that cannot refresh under the Windows writer hold', async () => {
    const env = await setupSeededHomes()
    const legacyHome = getOrcaManagedCodexHomePath()
    const storeLocks = join(env.systemHome, writerLocks.WRITER_LOCKS)
    const lockLinkType = process.platform === 'win32' ? 'junction' : 'dir'
    await symlink(storeLocks, join(legacyHome, writerLocks.WRITER_LOCKS), lockLinkType)
    const copyPath = join(legacyHome, 'sessions', DAY_REL)
    await mkdir(dirname(copyPath), { recursive: true })
    await writeFile(copyPath, '{"legacy":true}\n')
    const markerPath = join(legacyHome, '.orca-session-copies', `${DAY_REL}.json`)
    await mkdir(dirname(markerPath), { recursive: true })
    const [source, copy] = await Promise.all([stat(env.rolloutA), stat(copyPath)])
    await writeFile(
      markerPath,
      JSON.stringify({
        sourcePath: env.rolloutA,
        sourceSize: source.size,
        sourceMtimeMs: source.mtimeMs,
        targetSize: copy.size,
        targetMtimeMs: copy.mtimeMs
      })
    )
    vi.spyOn(writerLocks, 'startCodexThreadLockProbe')
      .mockResolvedValueOnce({ answer: 'idle' })
      .mockResolvedValueOnce({ answer: 'idle' })
    const releaseHold = vi.fn(async () => {})
    const holdLock = vi
      .spyOn(writerLocks, 'holdThreadLockFolders')
      .mockResolvedValue({ stillHeld: () => true, release: releaseHold })
    const whileUnlocked = vi
      .spyOn(legacyCopyLocks, 'whileUnlocked')
      .mockImplementation(async () => 'busy')
    const { prepareCodexSessionResumeForLaunch } = createCodexSessionResumeLaunchPreparation({
      getRuntimeHome: () => ({
        ...env.runtimeHome,
        getHostCodexHomePathsForSessionDiscovery: () => [
          ...env.runtimeHome.getHostCodexHomePathsForSessionDiscovery(),
          legacyHome
        ]
      }),
      getSettings: env.getSettings,
      now: () => NOW
    })
    let stopped = 0
    const realPlatform = process.platform
    try {
      Object.defineProperty(process, 'platform', { configurable: true, value: 'win32' })
      await expect(
        prepareCodexSessionResumeForLaunch({
          providerSession: { key: 'session_id', id: THREAD_ID, transcriptPath: copyPath },
          target: { runtime: 'host' },
          useSelectedAccount: true,
          accountRestart: {
            ptyId: 'pty-old',
            homeRoute: 'shared-home',
            originalHomePaths: [legacyHome],
            certifiedExited: true,
            stop: async () => {
              stopped += 1
            }
          }
        })
      ).rejects.toThrow('Retry resume')
      expect(stopped).toBe(1)
      expect(whileUnlocked).toHaveBeenCalled()
      expect(holdLock).toHaveBeenCalledWith([await realpath(storeLocks)], undefined, [THREAD_ID])
      expect(releaseHold).toHaveBeenCalledTimes(1)
      expect(await readFile(copyPath, 'utf8')).toBe('{"legacy":true}\n')
      await expect(stat(join(env.homeB, 'sessions', DAY_REL))).rejects.toThrow()
    } finally {
      whileUnlocked.mockRestore()
      Object.defineProperty(process, 'platform', { configurable: true, value: realPlatform })
    }
  })

  it('evaluates system default null key, expired cooldowns, and unknown owners', () => {
    const base = {
      accountCooldowns: {
        codex: {
          [HOST_SYSTEM_DEFAULT_USAGE_IDS.codex]: NOW + 10_000,
          'acc-expired': NOW - 1
        }
      },
      codexManagedAccounts: [
        {
          id: 'acc-expired',
          email: 'exp@example.test',
          managedHomePath: '/tmp/exp',
          createdAt: 1,
          updatedAt: 1,
          lastAuthenticatedAt: 10
        }
      ]
    }
    expect(
      isCodexHostAccountBlocked({
        accountId: undefined,
        settings: base,
        observations: undefined,
        now: NOW
      })
    ).toBe(true)
    expect(
      isCodexHostAccountBlocked({
        accountId: null,
        settings: base,
        observations: undefined,
        now: NOW
      })
    ).toBe(true)
    expect(
      isCodexHostAccountBlocked({
        accountId: 'acc-expired',
        settings: base,
        observations: undefined,
        now: NOW
      })
    ).toBe(false)
  })
})
