import { mkdir, mkdtemp, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { createCodexSessionResumeLaunchPreparation } from './codex-session-resume-launch-preparation'
import type { CodexRuntimeHomeService } from '../../../codex-accounts/runtime-home-service'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import { runPtyIpcSpawn } from '../../../ipc/pty/ipc/spawn-run'
import { makeRuntimePtySpawnTestDeps } from '../../../ipc/pty/runtime/spawn-preflight-test-deps-fixture'

vi.mock('../../hooks/installation/hook-service', () => ({
  codexHookService: { installForLaunchPrep: async () => {} }
}))
vi.mock('../../configuration/settings/codex-config-mirror', () => ({
  ensureCodexDaemonSocketGuard: () => {}
}))

it.runIf(process.platform === 'win32')(
  'keeps the existing PTY when an account restart has no recorded session',
  async () => {
    let stopped = false
    await expect(
      runPtyIpcSpawn(
        {
          ...makeRuntimePtySpawnTestDeps(),
          transitionSpawnHiddenRendererPtyDeliveryState: () => {},
          syncPtyBackgroundedDelivery: () => {},
          stopReplacedPty: async () => {
            stopped = true
            throw new Error('old PTY was stopped before proving the resume')
          }
        },
        { cols: 80, rows: 24, launchAgent: 'codex', command: 'codex', replacesPtyId: 'pty1' }
      )
    ).rejects.toThrow('codex_windows_restart_unverified')
    expect(stopped).toBe(false)
  }
)

it.runIf(process.platform === 'win32')(
  'requires the selected home and the captured path to reach the same recorded conversation',
  async () => {
    const root = await mkdtemp(join(tmpdir(), 'orca-codex-junction-restart-'))
    try {
      const home = join(root, 'system-home')
      const physicalHome = join(root, 'physical-home')
      const accountHome = join(root, 'account-home')
      const id = '00000000-0000-4000-8000-000000000001'
      const tail = join('2026', '12', '04', `rollout-2026-12-04T10-00-00-${id}.jsonl`)
      const physicalSessions = join(physicalHome, 'sessions')
      const rollout = join(physicalSessions, tail)
      const metadata = (sessionId: string) =>
        JSON.stringify({ type: 'session_meta', payload: { id: sessionId } }) + '\n'
      await mkdir(dirname(rollout), { recursive: true })
      await writeFile(rollout, metadata(id))
      await symlink(physicalHome, home, 'junction')
      await mkdir(accountHome)
      await symlink(join(home, 'sessions'), join(accountHome, 'sessions'), 'junction')

      const runtimeHome = {
        getHostCodexHomePathsForSessionDiscovery: () => [home, accountHome],
        getSelectedHostAccountCodexHomePath: () => accountHome,
        resolveSelectedHostAccountCodexHomePathForResume: () => accountHome,
        prepareAccountHistoryForPinnedHome: async () => {}
      } as unknown as CodexRuntimeHomeService
      const { prepareCodexSessionResumeForLaunch } = createCodexSessionResumeLaunchPreparation({
        getRuntimeHome: () => runtimeHome,
        getSettings: () =>
          ({
            activeCodexManagedAccountId: 'account',
            codexShareHistoryAcrossAccounts: true
          }) as GlobalSettings
      })
      const prepare = (transcriptPath: string | undefined) =>
        prepareCodexSessionResumeForLaunch({
          providerSession: { key: 'session_id', id, ...(transcriptPath ? { transcriptPath } : {}) },
          target: { runtime: 'host' },
          useSelectedAccount: true,
          proveSharedWindowsRestart: true
        })

      const prepared = await prepare(`\\\\?\\${rollout}`)
      expect(prepared).toMatchObject({ outcome: 'resume', codexHomePath: accountHome })
      expect(await prepare(join(home, 'sessions', tail))).toMatchObject({ outcome: 'resume' })
      await expect(prepare(undefined)).rejects.toThrow('codex_windows_restart_unverified')

      await writeFile(rollout, metadata('00000000-0000-4000-8000-000000000002'))
      await expect(prepare(`\\\\?\\${rollout}`)).rejects.toThrow('codex_windows_restart_unverified')
      await writeFile(rollout, metadata(id))

      const escapedDay = join(root, 'outside-day')
      await rename(dirname(rollout), escapedDay)
      await symlink(escapedDay, dirname(rollout), 'junction')
      await expect(prepare(join(home, 'sessions', tail))).rejects.toThrow(
        'codex_windows_restart_unverified'
      )
      if (prepared?.outcome !== 'resume' || !prepared.windowsRestart) {
        throw new Error('Expected a proof the host can recheck')
      }
      await expect(prepared.windowsRestart.recheck()).rejects.toThrow(
        'codex_windows_restart_unverified'
      )
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  }
)
