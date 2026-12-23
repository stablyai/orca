// Guards #74836 (STA-31459): repeated shared-mirror bridge passes must not re-probe already-mirrored compressed rollouts per file.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { countIo, expectIoAtScale } from '../../../../shared/testing/operation-count.test-support'
import { syncSystemCodexSessionsIntoManagedHomeIncrementally } from './codex-session-bridge'

const DAY_PARTS = ['2026', '05', '20'] as const

function rolloutFileName(index: number): string {
  const id = `0199a1b2-c3d4-7e5f-8a9b-${String(index).padStart(12, '0')}`
  return `rollout-2026-05-20T10-00-00-${id}.jsonl.zst`
}

function createHomes(): { root: string; systemHome: string } {
  const root = mkdtempSync(join(tmpdir(), 'orca-codex-bridge-perf-'))
  vi.stubEnv('ORCA_USER_DATA_PATH', join(root, 'user-data'))
  return { root, systemHome: join(root, 'system-codex-home') }
}

describe('codex session bridge compressed rollout pass', () => {
  const roots: string[] = []

  afterEach(() => {
    vi.unstubAllEnvs()
    for (const root of roots.splice(0)) {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('keeps repeated passes O(1) in filesystem probes as mirrored compressed rollouts scale 10x', async () => {
    const io = countIo()
    try {
      await expectIoAtScale(
        async (size) => {
          const homes = createHomes()
          roots.push(homes.root)
          const sourceDir = join(homes.systemHome, 'sessions', ...DAY_PARTS)
          mkdirSync(sourceDir, { recursive: true })
          for (let i = 0; i < size; i += 1) {
            writeFileSync(join(sourceDir, rolloutFileName(i)), `zst-${i}`)
          }
          const initial = await syncSystemCodexSessionsIntoManagedHomeIncrementally(
            { yieldMs: 0 },
            homes.systemHome
          )
          expect(initial).toEqual({ scannedFiles: size, linkedFiles: size })
          return homes
        },
        async (homes, size) => {
          const repeated = await syncSystemCodexSessionsIntoManagedHomeIncrementally(
            { yieldMs: 0 },
            homes.systemHome
          )
          expect(repeated).toEqual({ scannedFiles: size, linkedFiles: 0 })
        },
        {
          n: 50,
          ceiling: { fs: 7, rpc: 0, sql: 0 },
          io,
          cleanup: (homes) => {
            rmSync(homes.root, { recursive: true, force: true })
          }
        }
      )
    } finally {
      io.restore()
    }
  })
})
