// Guards #98462:
// 1) Warm discoverFiles over quiet pure-file leaf dirs must skip both readdir and file stats (O(1) per dir,
//    including 1-file dirs and WSL dev=0 files with non-zero inodes).
// 2) Warm Antigravity slot discovery with SessionDiscoveryStatCache must reuse quiet transcript stats
//    via observeDirectory(logsDir) instead of restating every slot's transcript_full.jsonl.

import { mkdir, mkdtemp, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { countIo, expectIoAtScale } from '#shared/testing/operation-count.test-support'
import * as wslFs from '../../native-chat/transcript-filesystem/wsl-transcript-fs-access'
import { discoverAntigravitySessionSlotRoot } from '../scanners/antigravity/antigravity-slot-discovery'
import {
  SessionDiscoveryStatCache,
  type SessionCommittedStat
} from './session-discovery-stat-cache'
import { discoverFiles } from './session-scanner-discovery'

const QUIET_MS = Date.parse('2026-05-01T10:00:00.000Z')
const QUIET_CUTOFF_MS = Date.parse('2026-05-02T10:00:00.000Z')

describe('SessionDiscoveryStatCache leaf-directory and slot-logs perf contract', () => {
  const roots: string[] = []

  afterEach(async () => {
    vi.useRealTimers()
    vi.restoreAllMocks()
    for (const root of roots.splice(0)) {
      await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
    }
  })

  it('keeps warm discovery O(1) in fs syscalls as quiet files in a leaf dir scale 10x (including WSL dev=0)', async () => {
    const io = countIo()
    try {
      const realStat = wslFs.wslGatedStat
      vi.spyOn(wslFs, 'wslGatedStat').mockImplementation(async (...args) => {
        const st = await realStat(...args)
        // Simulate Windows WSL 9P returning dev=0 with real non-zero ext4 inodes.
        return Object.assign(Object.create(Object.getPrototypeOf(st)), st, { dev: 0 })
      })

      await expectIoAtScale(
        async (size) => {
          vi.useRealTimers()
          const root = await mkdtemp(join(tmpdir(), 'orca-stat-cache-leaf-perf-'))
          roots.push(root)
          const dayDir = join(root, '2026-05-01')
          await mkdir(dayDir, { recursive: true })
          const quietDate = new Date(QUIET_MS)
          for (let i = 0; i < size; i += 1) {
            const p = join(dayDir, `rollout-${String(i).padStart(4, '0')}.jsonl`)
            await writeFile(p, `{"i":${i}}\n`)
            await utimes(p, quietDate, quietDate)
          }
          await utimes(dayDir, quietDate, quietDate)

          const seed = await discoverFiles({
            rootDir: root,
            limit: size + 10,
            agent: 'codex',
            issues: [],
            extensions: ['.jsonl']
          })
          const committed = new Map<string, SessionCommittedStat>(
            seed.files.map((file) => [
              file.path,
              {
                mtimeMs: file.mtimeMs,
                sizeBytes: file.sizeBytes ?? null,
                identity: { dev: file.dev ?? 0, ino: file.ino ?? 1 }
              }
            ])
          )
          // Advance Date.now() past the ctime granularity window without sleeping.
          vi.useFakeTimers({ toFake: ['Date'] })
          vi.setSystemTime(Date.now() + 10_000)

          const statCache = new SessionDiscoveryStatCache((filePath) => committed.get(filePath))
          statCache.beginPass(QUIET_CUTOFF_MS, true)
          await discoverFiles({
            rootDir: root,
            limit: size + 10,
            agent: 'codex',
            issues: [],
            extensions: ['.jsonl'],
            statCache
          })
          statCache.endPass()
          return { root, statCache }
        },
        async ({ root, statCache }, size) => {
          statCache.beginPass(QUIET_CUTOFF_MS, true)
          const discovery = await discoverFiles({
            rootDir: root,
            limit: size + 10,
            agent: 'codex',
            issues: [],
            extensions: ['.jsonl'],
            statCache
          })
          statCache.endPass()
          expect(discovery.files).toHaveLength(size)
        },
        {
          n: 5,
          // 1 readdir(root) + 1 stat(dayDir); 0 readdir(dayDir) and 0 per-file stats at 5 and 50 files.
          ceiling: { fs: 2, rpc: 0, sql: 0 },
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

  it('uses 1 fs syscall per quiet 1-file leaf directory (instead of readdir + file stat)', async () => {
    const io = countIo()
    try {
      await expectIoAtScale(
        async (size) => {
          vi.useRealTimers()
          const root = await mkdtemp(join(tmpdir(), 'orca-stat-cache-single-perf-'))
          roots.push(root)
          const quietDate = new Date(QUIET_MS)
          for (let i = 0; i < size; i += 1) {
            const dir = join(root, `day-${String(i).padStart(3, '0')}`)
            await mkdir(dir, { recursive: true })
            const file = join(dir, 'only.jsonl')
            await writeFile(file, '{"a":1}\n')
            await utimes(file, quietDate, quietDate)
            await utimes(dir, quietDate, quietDate)
          }

          const seed = await discoverFiles({
            rootDir: root,
            limit: size + 10,
            agent: 'codex',
            issues: [],
            extensions: ['.jsonl']
          })
          const committed = new Map<string, SessionCommittedStat>(
            seed.files.map((file) => [
              file.path,
              {
                mtimeMs: file.mtimeMs,
                sizeBytes: file.sizeBytes ?? null,
                identity:
                  file.dev !== undefined && file.ino !== undefined
                    ? { dev: file.dev, ino: file.ino }
                    : null
              }
            ])
          )
          vi.useFakeTimers({ toFake: ['Date'] })
          vi.setSystemTime(Date.now() + 10_000)

          const statCache = new SessionDiscoveryStatCache((filePath) => committed.get(filePath))
          statCache.beginPass(QUIET_CUTOFF_MS, true)
          await discoverFiles({
            rootDir: root,
            limit: size + 10,
            agent: 'codex',
            issues: [],
            extensions: ['.jsonl'],
            statCache
          })
          statCache.endPass()
          return { root, statCache }
        },
        async ({ root, statCache }, size) => {
          statCache.beginPass(QUIET_CUTOFF_MS, true)
          const discovery = await discoverFiles({
            rootDir: root,
            limit: size + 10,
            agent: 'codex',
            issues: [],
            extensions: ['.jsonl'],
            statCache
          })
          statCache.endPass()
          expect(discovery.files).toHaveLength(size)
        },
        {
          n: 3,
          // Exact literal budgets: 4 at n=3, 31 at 10n=30 (before: 7 at n=3, 61 at 10n=30).
          ceiling: (size) => ({ fs: size === 3 ? 4 : 31, rpc: 0, sql: 0 }),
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

  it('avoids restating quiet Antigravity slot transcripts when logsDir stamp is observed', async () => {
    const io = countIo()
    try {
      await expectIoAtScale(
        async (size) => {
          vi.useRealTimers()
          const root = await mkdtemp(join(tmpdir(), 'orca-stat-cache-slot-perf-'))
          roots.push(root)
          const slotsRoot = join(root, 'agy-sessions')
          const quietDate = new Date(QUIET_MS)
          for (let i = 0; i < size; i += 1) {
            const slotName = i.toString(16).padStart(32, 'a')
            const brainDir = join(slotsRoot, slotName, 'brain')
            const convDir = join(brainDir, `conv-${i}`)
            const logsDir = join(convDir, '.system_generated', 'logs')
            await mkdir(logsDir, { recursive: true })
            const fullPath = join(logsDir, 'transcript_full.jsonl')
            await writeFile(fullPath, '{"type":"USER_INPUT"}\n')
            await utimes(fullPath, quietDate, quietDate)
            await utimes(logsDir, quietDate, quietDate)
            await utimes(convDir, quietDate, quietDate)
            await utimes(brainDir, quietDate, quietDate)
          }

          const initial = await discoverAntigravitySessionSlotRoot({
            slotsRoot,
            limit: size + 10,
            keepScopeFiles: false,
            issues: [],
            options: {}
          })
          const committed = new Map<string, SessionCommittedStat>(
            initial.files.map((file) => [
              file.path,
              {
                mtimeMs: file.mtimeMs,
                sizeBytes: file.sizeBytes ?? null,
                identity:
                  file.dev !== undefined && file.ino !== undefined
                    ? { dev: file.dev, ino: file.ino }
                    : null
              }
            ])
          )
          vi.useFakeTimers({ toFake: ['Date'] })
          vi.setSystemTime(Date.now() + 10_000)

          const statCache = new SessionDiscoveryStatCache((filePath) => committed.get(filePath))
          statCache.beginPass(QUIET_CUTOFF_MS, false)
          await discoverAntigravitySessionSlotRoot({
            slotsRoot,
            limit: size + 10,
            keepScopeFiles: false,
            issues: [],
            options: { statCache }
          })
          statCache.endPass()
          return { root, slotsRoot, statCache }
        },
        async ({ slotsRoot, statCache }, size) => {
          statCache.beginPass(QUIET_CUTOFF_MS, true)
          const warm = await discoverAntigravitySessionSlotRoot({
            slotsRoot,
            limit: size + 10,
            keepScopeFiles: false,
            issues: [],
            options: { statCache }
          })
          statCache.endPass()
          expect(warm.files).toHaveLength(size)
        },
        {
          n: 2,
          // Exact literal budgets: 9 at n=2, 81 at 10n=20 (before: 11 at n=2, 101 at 10n=20).
          ceiling: (size) => ({ fs: size === 2 ? 9 : 81, rpc: 0, sql: 0 }),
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
