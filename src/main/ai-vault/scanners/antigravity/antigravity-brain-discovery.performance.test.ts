// Guards #98463: warm scans of standard Antigravity `brain/` roots must reuse the directory layout
// cache (skipping root, `<convId>/`, `.system_generated/`, and `logs/` readdirs and redundant missing-sibling lstats).

import { mkdir, mkdtemp, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { countIo, expectIoAtScale } from '#shared/testing/operation-count.test-support'
import { antigravityDiscoveries } from './session-scanner-antigravity-sources'

const QUIET_MS = Date.parse('2026-05-01T10:00:00.000Z')

describe('Antigravity standard brain root layout cache perf contract', () => {
  const roots: string[] = []

  afterEach(async () => {
    vi.useRealTimers()
    for (const root of roots.splice(0)) {
      await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
    }
  })

  it('bounds warm fs syscalls on standard brain roots without readdir or missing-sibling lstat', async () => {
    const io = countIo()
    try {
      await expectIoAtScale(
        async (size) => {
          vi.useRealTimers()
          const root = await mkdtemp(join(tmpdir(), 'orca-agy-brain-perf-'))
          roots.push(root)
          const brainDir = join(root, 'brain')
          const quietDate = new Date(QUIET_MS)
          for (let i = 0; i < size; i += 1) {
            const convDir = join(brainDir, `conv-${String(i).padStart(3, '0')}`)
            const logsDir = join(convDir, '.system_generated', 'logs')
            await mkdir(logsDir, { recursive: true })
            const fullPath = join(logsDir, 'transcript_full.jsonl')
            const artifactPath = join(convDir, 'notes.md')
            await writeFile(fullPath, '{"type":"USER_INPUT"}\n')
            await writeFile(artifactPath, '# Notes\n')
            await utimes(fullPath, quietDate, quietDate)
            await utimes(artifactPath, quietDate, quietDate)
            await utimes(logsDir, quietDate, quietDate)
            await utimes(convDir, quietDate, quietDate)
          }
          await utimes(brainDir, quietDate, quietDate)

          vi.useFakeTimers({ toFake: ['Date'] })
          vi.setSystemTime(Date.now() + 10_000)

          // Warm the layout cache with one cold scan.
          const [cold] = await Promise.all(
            antigravityDiscoveries(
              { antigravityBrainDir: brainDir, includeAntigravityIdeSessions: false },
              [],
              size + 10,
              []
            )
          )
          expect(cold!.files).toHaveLength(size)
          return { root, brainDir }
        },
        async ({ brainDir }, size) => {
          const [warm] = await Promise.all(
            antigravityDiscoveries(
              { antigravityBrainDir: brainDir, includeAntigravityIdeSessions: false },
              [],
              size + 10,
              []
            )
          )
          expect(warm!.files).toHaveLength(size)
          expect(warm!.antigravityConversationIds?.size).toBe(size)
          expect(warm!.antigravityArtifactPaths?.size).toBe(size)
        },
        {
          n: 3,
          // Exact literal budgets: 13 at n=3, 121 at 10n=30
          // (1 stat brainDir + 4 lstats/conv: conv, .system_generated, logs, transcript_full;
          //  before: 16 at n=3, 151 at 10n=30 with 3 readdirs + stat + missing-sibling lstat per conv).
          ceiling: (size) => ({ fs: size === 3 ? 13 : 121, rpc: 0, sql: 0 }),
          io,
          cleanup: async ({ root }) => {
            await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
          }
        }
      )
    } finally {
      io.restore()
    }
  })
})
