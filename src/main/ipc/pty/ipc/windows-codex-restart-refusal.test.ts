import { expect, it } from 'vitest'
import { runPtyIpcSpawn } from './spawn-run'
import { makeRuntimePtySpawnTestDeps } from '../runtime/spawn-preflight-test-deps-fixture'
import type { PtySpawnIpcDeps } from './spawn-types'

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
  } finally {
    Object.defineProperty(process, 'platform', { configurable: true, value: realPlatform })
  }
})
