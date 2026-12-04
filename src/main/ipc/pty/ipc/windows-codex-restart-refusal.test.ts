import { expect, it, vi } from 'vitest'
import { runPtyIpcSpawn } from './spawn-run'
import { makeRuntimePtySpawnTestDeps } from '../runtime/spawn-preflight-test-deps-fixture'
import type { PtySpawnIpcDeps } from './spawn-types'

vi.mock(
  '../../../codex/configuration/homes/codex-pane-account-registry',
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import('../../../codex/configuration/homes/codex-pane-account-registry')
    >()),
    getCodexPaneAccount: (ptyId: string) => {
      if (ptyId === 'pty-host') {
        return { selectionKey: 'host', accountId: null }
      }
      if (ptyId === 'pty-wsl') {
        return { selectionKey: 'wsl:Ubuntu', accountId: null }
      }
      return null
    }
  })
)

it('keeps the old native Windows Codex PTY when shared history is enabled', async () => {
  const realPlatform = process.platform
  Object.defineProperty(process, 'platform', { configurable: true, value: 'win32' })
  try {
    const deps: PtySpawnIpcDeps = {
      ...makeRuntimePtySpawnTestDeps(),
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
  } finally {
    Object.defineProperty(process, 'platform', { configurable: true, value: realPlatform })
  }
})
