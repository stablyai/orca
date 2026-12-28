import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { runPtyIpcSpawn } from './spawn-run'
import { makeRuntimePtySpawnTestDeps } from '../runtime/spawn-preflight-test-deps-fixture'
import type { PtySpawnIpcDeps } from '../spawn/spawn-types'
import { getDefaultSettings } from '../../../../shared/orca-profiles/constants'
import { getLocalPtyProvider } from '../../../providers/pty/registry'
import { DaemonPtyInventoryObservation } from '../../../daemon/providers/adapter/daemon-pty-inventory-observation'
import { createCodexSessionResumeLaunchPreparation } from '../../../codex/history/resume/codex-session-resume-launch-preparation'
import {
  CODEX_WINDOWS_RESTART_KEPT_RUNNING,
  CODEX_WINDOWS_RESTART_UNAVAILABLE
} from '../../../pty/host-env/codex-resume'
import * as writerLocks from '../../../codex/history/shared-store/codex-thread-writer-locks'

it.each(['original writer is unproven', 'destination lock folder is a file'])(
  'keeps a verified conversation running when the %s',
  async (failure) => {
    const dataDir = await mkdtemp(join(tmpdir(), 'orca-codex-unproven-writer-'))
    vi.stubEnv('ORCA_USER_DATA_PATH', dataDir)
    const realPlatform = process.platform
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
      Object.defineProperty(process, 'platform', { configurable: true, value: 'win32' })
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
      Object.defineProperty(process, 'platform', { configurable: true, value: realPlatform })
      probe.mockRestore()
      vi.unstubAllEnvs()
      await rm(dataDir, { recursive: true, force: true })
    }
  }
)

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
