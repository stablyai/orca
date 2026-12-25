import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { runPtyIpcSpawn } from './spawn-run'
import { makeRuntimePtySpawnTestDeps } from '../runtime/spawn-preflight-test-deps-fixture'
import type { PtySpawnIpcDeps } from './spawn-types'
import { getDefaultSettings } from '../../../../shared/orca-profiles/constants'
import { getLocalPtyProvider } from '../provider/registry'
import { DaemonPtyInventoryObservation } from '../../../daemon/providers/adapter/daemon-pty-inventory-observation'
import { createCodexSessionResumeLaunchPreparation } from '../../../codex/history/resume/codex-session-resume-launch-preparation'
import { prepareWindowsCodexAccountRestartAfterExit } from '../host-env/windows-codex-restart-after-exit'
import {
  CODEX_WINDOWS_RESTART_KEPT_RUNNING,
  CODEX_WINDOWS_RESTART_UNAVAILABLE,
  prepareCodexResumeHome
} from '../host-env/codex-resume'
import * as writerLocks from '../../../codex/history/shared-store/codex-thread-writer-locks'
import { resolveCodexPaneLaunchAccount } from '../../../codex/configuration/homes/codex-pane-launch-account'

it.each(['original writer is unproven', 'destination lock folder is a file'])(
  'keeps a verified conversation running when the %s',
  async (failure) => {
    const dataDir = await mkdtemp(join(tmpdir(), 'orca-codex-unproven-writer-'))
    vi.stubEnv('ORCA_USER_DATA_PATH', dataDir)
    const probe = vi.spyOn(writerLocks, 'startCodexThreadLockProbe')
    try {
      const home = join(dataDir, 'codex')
      const target = join(dataDir, 'target')
      const day = join(home, 'sessions', '2026', '12', '04')
      const id = '00000000-0000-4000-8000-000000000726'
      const transcriptPath = join(day, `rollout-2026-12-04T00-00-00-${id}.jsonl`)
      await mkdir(day, { recursive: true })
      await writeFile(transcriptPath, '{}\n')
      if (failure === 'destination lock folder is a file') {
        await mkdir(join(home, writerLocks.WRITER_LOCKS))
        await mkdir(target)
        await writeFile(join(target, writerLocks.WRITER_LOCKS), '')
        probe.mockResolvedValue({ answer: 'held' })
      }
      const { prepareCodexSessionResumeForLaunch } = createCodexSessionResumeLaunchPreparation({
        getSettings: () => getDefaultSettings(dataDir),
        getRuntimeHome: () => ({
          getHostCodexHomePathsForSessionDiscovery: () => [home],
          getRetainedHostCodexHookHomePaths: () => [home],
          isHostSystemDefaultRealHomeSelected: () => false,
          prepareAccountHistoryForPinnedHome: async () => {},
          resolveSelectedHostAccountCodexHomePathForResume: () => target
        })
      })
      await expect(
        prepareCodexSessionResumeForLaunch({
          providerSession: { key: 'session_id', id, transcriptPath },
          target: { runtime: 'host' },
          useSelectedAccount: true,
          accountRestart: {
            ptyId: 'pty-old',
            stop: async () => {
              throw new Error('Reached the stop without writer proof')
            }
          }
        })
      ).rejects.toThrow(CODEX_WINDOWS_RESTART_UNAVAILABLE)
    } finally {
      probe.mockRestore()
      vi.unstubAllEnvs()
      await rm(dataDir, { recursive: true, force: true })
    }
  }
)

it('restarts the old session in its original home when the post-stop lock wait fails', async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'orca-codex-post-stop-wait-'))
  vi.stubEnv('ORCA_USER_DATA_PATH', dataDir)
  // Preparing the old home installs its hooks, whose scripts live in ~/.orca.
  vi.stubEnv('HOME', dataDir)
  vi.stubEnv('USERPROFILE', dataDir)
  const probe = vi
    .spyOn(writerLocks, 'startCodexThreadLockProbe')
    .mockResolvedValueOnce({ answer: 'held' })
    .mockResolvedValueOnce(null)
  const releaseHold = vi.fn(async () => {})
  const holdLock = vi
    .spyOn(writerLocks, 'holdThreadLockFolders')
    .mockResolvedValue({ stillHeld: () => true, release: releaseHold })
  let stops = 0
  try {
    const sharedSessions = join(dataDir, 'shared-sessions')
    const home = join(dataDir, 'codex-old')
    const target = join(dataDir, 'codex-new')
    const day = join(sharedSessions, '2026', '12', '04')
    const id = '00000000-0000-4000-8000-000000000726'
    const transcriptPath = join(day, `rollout-2026-12-04T00-00-00-${id}.jsonl`)
    await mkdir(day, { recursive: true })
    await writeFile(transcriptPath, '{}\n')
    await mkdir(join(home, writerLocks.WRITER_LOCKS), { recursive: true })
    await mkdir(target, { recursive: true })
    const lockLinkType = process.platform === 'win32' ? 'junction' : 'dir'
    await symlink(
      join(home, writerLocks.WRITER_LOCKS),
      join(target, writerLocks.WRITER_LOCKS),
      lockLinkType
    )
    await symlink(sharedSessions, join(home, 'sessions'), 'junction')
    await symlink(sharedSessions, join(target, 'sessions'), 'junction')
    const { prepareCodexSessionResumeForLaunch } = createCodexSessionResumeLaunchPreparation({
      getSettings: () => getDefaultSettings(dataDir),
      getRuntimeHome: () => ({
        getHostCodexHomePathsForSessionDiscovery: () => [home, target],
        getRetainedHostCodexHookHomePaths: () => [home],
        isHostSystemDefaultRealHomeSelected: () => false,
        prepareAccountHistoryForPinnedHome: async () => {},
        resolveSelectedHostAccountCodexHomePathForResume: () => target
      })
    })
    const prepared = await prepareCodexSessionResumeForLaunch({
      providerSession: { key: 'session_id', id, transcriptPath },
      target: { runtime: 'host' },
      useSelectedAccount: true,
      accountRestart: {
        ptyId: 'pty-old',
        homeRoute: 'account-home',
        stop: async () => {
          stops += 1
        }
      }
    })
    expect(prepared).toMatchObject({
      outcome: 'resume',
      codexHomePath: home,
      windowsRestartKeptOldAccount: true
    })
    expect(stops).toBe(1)
    // A subsequent retry on the fallback PTY succeeds once the other Codex releases the lock ('idle').
    probe.mockResolvedValueOnce({ answer: 'idle' }).mockResolvedValueOnce({ answer: 'idle' })
    const retried = await prepareCodexSessionResumeForLaunch({
      providerSession: { key: 'session_id', id, transcriptPath },
      target: { runtime: 'host' },
      useSelectedAccount: true,
      accountRestart: {
        ptyId: 'pty-fallback',
        homeRoute: 'account-home',
        allowIdlePreStopCheck: true,
        stop: async () => {
          stops += 1
        }
      }
    })
    expect(retried).toMatchObject({ outcome: 'resume', codexHomePath: target })
    expect(
      retried?.outcome === 'resume' ? retried.windowsRestartKeptOldAccount : undefined
    ).toBeUndefined()
    expect(retried?.outcome === 'resume' ? retried.releaseWindowsWriterHold : undefined).toBeTypeOf(
      'function'
    )
    if (retried?.outcome === 'resume') {
      await retried.releaseWindowsWriterHold?.()
    }
    expect(releaseHold).toHaveBeenCalledTimes(1)
    expect(stops).toBe(2)
    // Blocked probe on retry still refuses before stopping; non-fallback pane still refuses 'idle'.
    probe.mockResolvedValueOnce(null)
    await expect(
      prepareCodexSessionResumeForLaunch({
        providerSession: { key: 'session_id', id, transcriptPath },
        target: { runtime: 'host' },
        useSelectedAccount: true,
        accountRestart: {
          ptyId: 'pty-fallback',
          homeRoute: 'account-home',
          allowIdlePreStopCheck: true,
          stop: async () => {
            throw new Error('Reached stop despite blocked probe')
          }
        }
      })
    ).rejects.toThrow(CODEX_WINDOWS_RESTART_UNAVAILABLE)
    probe.mockResolvedValueOnce({ answer: 'idle' })
    await expect(
      prepareCodexSessionResumeForLaunch({
        providerSession: { key: 'session_id', id, transcriptPath },
        target: { runtime: 'host' },
        useSelectedAccount: true,
        accountRestart: {
          ptyId: 'pty-unproven',
          homeRoute: 'account-home',
          stop: async () => {
            throw new Error('Reached stop without writer proof')
          }
        }
      })
    ).rejects.toThrow(CODEX_WINDOWS_RESTART_UNAVAILABLE)
    const launchRecord = resolveCodexPaneLaunchAccount({
      pinnedByResume: true,
      launchCodexHomePath: prepared?.outcome === 'resume' ? prepared.codexHomePath : null,
      systemCodexHomePath: join(dataDir, 'system-home'),
      target: { runtime: 'host' },
      settings: {
        activeCodexManagedAccountId: 'acc-new',
        activeCodexManagedAccountIdsByRuntime: { host: 'acc-new', wsl: {} },
        codexManagedAccounts: [
          {
            id: 'acc-old',
            email: 'old@example.test',
            managedHomePath: home,
            createdAt: 1,
            updatedAt: 1,
            lastAuthenticatedAt: 1
          },
          {
            id: 'acc-new',
            email: 'new@example.test',
            managedHomePath: target,
            createdAt: 2,
            updatedAt: 2,
            lastAuthenticatedAt: 2
          }
        ]
      }
    })
    expect(launchRecord).toEqual({
      selectionKey: 'host',
      accountId: 'acc-old',
      homeRoute: 'account-home'
    })
  } finally {
    probe.mockRestore()
    holdLock.mockRestore()
    vi.unstubAllEnvs()
    await rm(dataDir, { recursive: true, force: true })
  }
})

it('does not report a kept-old account when the guarded fallback resumes in another home', async () => {
  const realPlatform = process.platform
  Object.defineProperty(process, 'platform', { configurable: true, value: 'win32' })
  const id = '00000000-0000-4000-8000-000000000786'
  const oldHome = join(tmpdir(), 'orca-codex-old-home')
  const otherHome = join(tmpdir(), 'orca-codex-other-home')
  const prepareCalls: boolean[] = []
  try {
    const result = await prepareWindowsCodexAccountRestartAfterExit({
      restart: {
        replacesPtyId: 'pty-old',
        wsl: false,
        homeRoute: 'account-home',
        originalHomePaths: [oldHome]
      },
      resumeProviderSession: {
        key: 'session_id',
        id,
        transcriptPath: join(
          oldHome,
          'sessions',
          '2026',
          '12',
          '04',
          `rollout-2026-12-04T00-00-00-${id}.jsonl`
        )
      },
      command: `codex resume ${id}`,
      shareHistoryAcrossAccounts: true,
      prepareCodexResumeHome: ({ providerSession, accountRestart }) => {
        prepareCalls.push(Boolean(accountRestart))
        if (!providerSession) {
          return null
        }
        return {
          providerSession,
          preparation: accountRestart
            ? Promise.reject(new Error(CODEX_WINDOWS_RESTART_UNAVAILABLE))
            : Promise.resolve({ outcome: 'resume', codexHomePath: otherHome })
        }
      }
    })
    expect(prepareCalls).toEqual([true, false])
    expect(result?.keptOldAccount).toBeUndefined()
    expect(await result?.prepared.preparation).toMatchObject({
      outcome: 'resume',
      codexHomePath: otherHome
    })
  } finally {
    Object.defineProperty(process, 'platform', { configurable: true, value: realPlatform })
  }
})

it('does not grant an after-exit old-account resume the lock-proven retry exception', async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'orca-codex-after-exit-proof-'))
  vi.stubEnv('ORCA_USER_DATA_PATH', dataDir)
  vi.stubEnv('HOME', dataDir)
  vi.stubEnv('USERPROFILE', dataDir)
  const realPlatform = process.platform
  try {
    const home = join(dataDir, 'codex')
    const day = join(home, 'sessions', '2026', '12', '04')
    const id = '00000000-0000-4000-8000-000000000786'
    const transcriptPath = join(day, `rollout-2026-12-04T00-00-00-${id}.jsonl`)
    await mkdir(day, { recursive: true })
    await writeFile(transcriptPath, '{}\n')
    const { prepareCodexSessionResumeForLaunch } = createCodexSessionResumeLaunchPreparation({
      getSettings: () => getDefaultSettings(dataDir),
      getRuntimeHome: () => ({
        getHostCodexHomePathsForSessionDiscovery: () => [home],
        getRetainedHostCodexHookHomePaths: () => [home],
        isHostSystemDefaultRealHomeSelected: () => false,
        prepareAccountHistoryForPinnedHome: async () => {},
        resolveSelectedHostAccountCodexHomePathForResume: () => home
      })
    })
    Object.defineProperty(process, 'platform', { configurable: true, value: 'win32' })
    const result = await prepareWindowsCodexAccountRestartAfterExit({
      restart: { replacesPtyId: 'pty-old', wsl: false, originalHomePaths: [home] },
      resumeProviderSession: { key: 'session_id', id, transcriptPath },
      command: undefined,
      shareHistoryAcrossAccounts: true,
      prepareCodexResumeHome: (args) =>
        prepareCodexResumeHome(prepareCodexSessionResumeForLaunch, args)
    })
    expect(result?.keptOldAccount).toBe(true)
    const resolved = await result?.prepared.preparation
    expect(resolved).toMatchObject({ outcome: 'resume', codexHomePath: home })
    expect(
      resolved?.outcome === 'resume' ? resolved.windowsRestartKeptOldAccount : undefined
    ).toBeUndefined()
    expect(
      resolved?.outcome === 'resume' ? resolved.releaseWindowsWriterHold : undefined
    ).toBeUndefined()
  } finally {
    Object.defineProperty(process, 'platform', { configurable: true, value: realPlatform })
    vi.unstubAllEnvs()
    await rm(dataDir, { recursive: true, force: true })
  }
})

it('keeps the old native Windows Codex PTY when its resume cannot be verified', async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'orca-codex-restart-'))
  const realPlatform = process.platform
  vi.stubEnv('ORCA_USER_DATA_PATH', dataDir)
  const inventory = new DaemonPtyInventoryObservation(new Set(), new Map())
  const listing = inventory.begin()
  inventory.commit(
    listing,
    new Map([
      ['pty-legacy-host', 'native-generation'],
      ['pty-legacy-wsl', 'wsl-generation']
    ]),
    new Map([['pty-legacy-wsl', 'wsl-generation']])
  )
  inventory.end(listing)
  const runtimeProof = vi
    .spyOn(getLocalPtyProvider(), 'hasProvenWslPty')
    .mockImplementation((id, incarnation) => inventory.hasProvenWslPty(id, incarnation))
  try {
    await writeFile(
      join(dataDir, 'codex-pane-accounts.json'),
      JSON.stringify({
        version: 2,
        panes: {
          'pty-host': { selectionKey: 'host', accountId: null },
          'pty-wsl': { selectionKey: 'wsl:Ubuntu', accountId: null }
        }
      })
    )
    Object.defineProperty(process, 'platform', { configurable: true, value: 'win32' })
    const deps: PtySpawnIpcDeps = {
      ...makeRuntimePtySpawnTestDeps(),
      prepareCodexResumeHome: ({ providerSession }) =>
        providerSession
          ? {
              providerSession,
              preparation: Promise.resolve({ outcome: 'fresh', claimedCodexProvenance: true })
            }
          : null,
      getSettings: () => ({
        ...getDefaultSettings(dataDir),
        terminalWindowsShell: 'powershell.exe',
        codexShareHistoryAcrossAccounts: true
      }),
      transitionSpawnHiddenRendererPtyDeliveryState: () => {},
      syncPtyBackgroundedDelivery: () => {},
      stopReplacedPty: async () => {
        throw new Error('Old PTY reached the replacement stop')
      }
    }
    const id = '00000000-0000-4000-8000-000000000726'
    const recordedSession = {
      key: 'session_id' as const,
      id,
      transcriptPath: `\\\\?\\D:\\.codex\\sessions\\2026\\12\\04\\rollout-2026-12-04T00-00-00-${id}.jsonl`
    }
    // No recorded conversation restarts fresh on the new account just like main.
    await expect(
      runPtyIpcSpawn(deps, {
        cols: 80,
        rows: 24,
        launchAgent: 'codex',
        command: 'codex',
        replacesPtyId: 'pty-host'
      })
    ).rejects.toThrow('Old PTY reached the replacement stop')
    for (const resumeProviderSession of [{ key: 'session_id' as const, id }, recordedSession]) {
      await expect(
        runPtyIpcSpawn(deps, {
          cols: 80,
          rows: 24,
          launchAgent: 'codex',
          command: `codex resume ${id}`,
          replacesPtyId: 'pty-old',
          resumeProviderSession
        })
      ).rejects.toThrow(CODEX_WINDOWS_RESTART_KEPT_RUNNING)
    }
    await expect(
      runPtyIpcSpawn(deps, {
        cols: 80,
        rows: 24,
        launchAgent: 'codex',
        command: `codex resume ${id}`,
        shellOverride: 'wsl.exe',
        replacesPtyId: 'pty-host',
        resumeProviderSession: recordedSession
      })
    ).rejects.toThrow(CODEX_WINDOWS_RESTART_KEPT_RUNNING)
    await expect(
      runPtyIpcSpawn(deps, {
        cols: 80,
        rows: 24,
        launchAgent: 'codex',
        command: `codex resume ${id}`,
        shellOverride: 'powershell.exe',
        replacesPtyId: 'pty-wsl',
        resumeProviderSession: recordedSession
      })
    ).rejects.toThrow('Old PTY reached the replacement stop')
    for (const replacesPtyId of ['pty-legacy-host', 'pty-missing-runtime']) {
      await expect(
        runPtyIpcSpawn(deps, {
          cols: 80,
          rows: 24,
          launchAgent: 'codex',
          command: `codex resume ${id}`,
          shellOverride: 'wsl.exe',
          replacesPtyId,
          resumeProviderSession: recordedSession
        })
      ).rejects.toThrow(CODEX_WINDOWS_RESTART_KEPT_RUNNING)
    }
    const restartLegacyWsl = () =>
      runPtyIpcSpawn(deps, {
        cols: 80,
        rows: 24,
        launchAgent: 'codex',
        command: `codex resume ${id}`,
        shellOverride: 'powershell.exe',
        replacesPtyId: 'pty-legacy-wsl',
        resumeProviderSession: recordedSession
      })
    await expect(restartLegacyWsl()).rejects.toThrow('Old PTY reached the replacement stop')
    const oldListing = inventory.begin()
    inventory.spawned('pty-legacy-wsl', 'native-generation', null)
    inventory.commit(
      oldListing,
      new Map([['pty-legacy-wsl', 'wsl-generation']]),
      new Map([['pty-legacy-wsl', 'wsl-generation']])
    )
    inventory.end(oldListing)
    await expect(restartLegacyWsl()).rejects.toThrow(CODEX_WINDOWS_RESTART_KEPT_RUNNING)
    const stoppedPtyIds: string[] = []
    const prepareCalls: {
      useSelectedAccount: boolean | undefined
      hasAccountRestart: boolean
    }[] = []
    const postStopDeps: PtySpawnIpcDeps = {
      ...deps,
      stopReplacedPty: async (ptyId) => {
        stoppedPtyIds.push(ptyId)
      },
      prepareCodexResumeHome: ({ providerSession, accountRestart, useSelectedAccount }) => {
        prepareCalls.push({
          useSelectedAccount,
          hasAccountRestart: Boolean(accountRestart)
        })
        if (!providerSession) {
          return null
        }
        return accountRestart
          ? {
              providerSession,
              preparation: (async () => {
                await accountRestart.stop()
                throw new Error(CODEX_WINDOWS_RESTART_UNAVAILABLE)
              })()
            }
          : {
              providerSession,
              preparation: Promise.resolve({ outcome: 'resume', codexHomePath: 'D:\\.codex' })
            }
      }
    }
    const providerSpawn = vi
      .spyOn(getLocalPtyProvider(), 'spawn')
      .mockRejectedValueOnce(new Error('Reached replacement provider spawn'))
    try {
      const postStopResult = await runPtyIpcSpawn(postStopDeps, {
        cols: 80,
        rows: 24,
        launchAgent: 'codex',
        command: `codex resume ${id}`,
        replacesPtyId: 'pty-host',
        resumeProviderSession: {
          key: 'session_id',
          id,
          transcriptPath: `\\\\?\\D:\\.codex\\sessions\\2026\\12\\04\\rollout-2026-12-04T00-00-00-${id}.jsonl`
        }
      }).catch((error: unknown) => error)
      expect(stoppedPtyIds).toEqual(['pty-host'])
      expect(prepareCalls).toEqual([
        { useSelectedAccount: true, hasAccountRestart: true },
        { useSelectedAccount: false, hasAccountRestart: false }
      ])
      expect(providerSpawn).toHaveBeenCalledTimes(1)
      expect(postStopResult).toBeInstanceOf(Error)
      if (!(postStopResult instanceof Error)) {
        throw new Error('Expected sentinel spawn error')
      }
      expect(postStopResult.message).toBe('Reached replacement provider spawn')
    } finally {
      providerSpawn.mockRestore()
    }
  } finally {
    Object.defineProperty(process, 'platform', { configurable: true, value: realPlatform })
    runtimeProof.mockRestore()
    vi.unstubAllEnvs()
    await rm(dataDir, { recursive: true, force: true })
  }
})
