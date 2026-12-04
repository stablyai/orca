import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { runPtyIpcSpawn } from './spawn-run'
import { makeRuntimePtySpawnTestDeps } from '../runtime/spawn-preflight-test-deps-fixture'
import type { PtySpawnIpcDeps } from './spawn-types'
import { getDefaultSettings } from '../../../../shared/orca-profiles/constants'
import { getLocalPtyProvider } from '../provider/registry'

it('keeps the old native Windows Codex PTY when shared history is enabled', async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'orca-codex-restart-'))
  const realPlatform = process.platform
  vi.stubEnv('ORCA_USER_DATA_PATH', dataDir)
  const listProcesses = vi.spyOn(getLocalPtyProvider(), 'listProcesses').mockResolvedValue([
    { id: 'pty-legacy-host', cwd: dataDir, title: 'Codex', wslDistro: null },
    { id: 'pty-legacy-wsl', cwd: dataDir, title: 'Codex', wslDistro: 'Ubuntu' }
  ])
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
    for (const resumeProviderSession of [
      undefined,
      {
        key: 'session_id' as const,
        id,
        transcriptPath: `\\\\?\\D:\\.codex\\sessions\\2026\\12\\04\\rollout-2026-12-04T00-00-00-${id}.jsonl`
      }
    ]) {
      await expect(
        runPtyIpcSpawn(deps, {
          cols: 80,
          rows: 24,
          launchAgent: 'codex',
          command: resumeProviderSession ? `codex resume ${id}` : 'codex',
          replacesPtyId: 'pty-old',
          resumeProviderSession
        })
      ).rejects.toThrow('codex_windows_shared_history_restart_unavailable')
    }
    await expect(
      runPtyIpcSpawn(deps, {
        cols: 80,
        rows: 24,
        launchAgent: 'codex',
        command: 'codex',
        shellOverride: 'wsl.exe',
        replacesPtyId: 'pty-host'
      })
    ).rejects.toThrow('codex_windows_shared_history_restart_unavailable')
    await expect(
      runPtyIpcSpawn(deps, {
        cols: 80,
        rows: 24,
        launchAgent: 'codex',
        command: 'codex',
        shellOverride: 'powershell.exe',
        replacesPtyId: 'pty-wsl'
      })
    ).rejects.toThrow('Old PTY reached the replacement stop')
    for (const replacesPtyId of ['pty-legacy-host', 'pty-missing-runtime']) {
      await expect(
        runPtyIpcSpawn(deps, {
          cols: 80,
          rows: 24,
          launchAgent: 'codex',
          command: 'codex',
          shellOverride: 'wsl.exe',
          replacesPtyId
        })
      ).rejects.toThrow('codex_windows_shared_history_restart_unavailable')
    }
    await expect(
      runPtyIpcSpawn(deps, {
        cols: 80,
        rows: 24,
        launchAgent: 'codex',
        command: 'codex',
        shellOverride: 'powershell.exe',
        replacesPtyId: 'pty-legacy-wsl'
      })
    ).rejects.toThrow('Old PTY reached the replacement stop')
  } finally {
    Object.defineProperty(process, 'platform', { configurable: true, value: realPlatform })
    listProcesses.mockRestore()
    vi.unstubAllEnvs()
    await rm(dataDir, { recursive: true, force: true })
  }
})
