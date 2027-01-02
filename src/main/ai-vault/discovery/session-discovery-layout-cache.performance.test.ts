// Perf contract for #102510 (quiet directory layout cache in discoverFiles + StatCache):
// Warm reuse passes for Claude project buckets and Codex date trees must skip readdir and quiet
// file stats (including 1-file directories) and share verified listings with retirement checks.

import {
  appendFile,
  chmod,
  mkdir,
  mkdtemp,
  rename,
  rm,
  stat,
  symlink,
  unlink,
  utimes,
  writeFile
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { countIo, expectIoAtScale } from '#shared/testing/operation-count.test-support'
import {
  SessionSearchDirectoryListings,
  withVerifiedDirectoryListings
} from '../../ai-vault-search/discovery/session-search-directory-listings'
import { retireDeletedSessionSearchSources } from '../../ai-vault-search/discovery/session-search-deleted-sources'
import { isClaudeProjectBucketDirectory } from '../scanners/claude/claude-project-dir-encoding'
import {
  SessionDiscoveryStatCache,
  type SessionCommittedStat
} from './session-discovery-stat-cache'
import { directoryIdentity } from './session-file-observation'
import { discoverFiles } from './session-scanner-discovery'

const QUIET_FILE_MS = Date.parse('2026-05-01T10:00:00.000Z')
const QUIET_CUTOFF_MS = Date.parse('2026-05-02T10:00:00.000Z')
const PASS_NOW_MS = Date.parse('2026-05-03T10:00:00.000Z')

async function recordCommittedStat(
  committed: Map<string, SessionCommittedStat>,
  filePath: string
): Promise<void> {
  const info = await stat(filePath)
  committed.set(filePath, {
    mtimeMs: info.mtimeMs,
    sizeBytes: info.size,
    identity: { dev: info.dev, ino: info.ino }
  })
}

function createVerifiedListings(statCache: SessionDiscoveryStatCache) {
  return withVerifiedDirectoryListings(new SessionSearchDirectoryListings(), (dir) =>
    statCache.verifiedDirectoryNames(dir)
  )
}

describe('session discovery quiet directory layout cache', () => {
  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('keeps Codex date-tree discovery and retirement constant across 10x files', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: PASS_NOW_MS })
    const io = countIo()
    const quietDate = new Date(QUIET_FILE_MS)
    const dayNames = ['01', '02', '03', '04'] as const
    try {
      await expectIoAtScale(
        async (size) => {
          const root = await mkdtemp(join(tmpdir(), 'orca-codex-layout-perf-'))
          const yearDir = join(root, '2026')
          const monthDir = join(yearDir, '05')
          const committed = new Map<string, SessionCommittedStat>()
          const allPaths: string[] = []
          for (const [dayIndex, day] of dayNames.entries()) {
            const dayDir = join(monthDir, day)
            await mkdir(dayDir, { recursive: true })
            for (let i = 0; i < size; i += 1) {
              const filePath = join(dayDir, `rollout-2026-05-${day}-${i}.jsonl`)
              await writeFile(filePath, '{"type":"session_meta"}\n')
              const fileDate = new Date(QUIET_FILE_MS + (dayIndex * size + i) * 100)
              await utimes(filePath, fileDate, fileDate)
              await recordCommittedStat(committed, filePath)
              allPaths.push(filePath)
            }
            await utimes(dayDir, quietDate, quietDate)
          }
          await utimes(monthDir, quietDate, quietDate)
          await utimes(yearDir, quietDate, quietDate)
          await utimes(root, quietDate, quietDate)

          const statCache = new SessionDiscoveryStatCache((path) => committed.get(path))
          statCache.beginPass(QUIET_CUTOFF_MS, false)
          const initial = await discoverFiles({
            rootDir: root,
            limit: 12,
            agent: 'codex',
            issues: [],
            extensions: ['.jsonl', '.zst'],
            statCache
          })
          statCache.endPass()
          expect(initial.files).toHaveLength(12)
          return { root, allPaths, statCache }
        },
        async ({ root, allPaths, statCache }) => {
          statCache.beginPass(QUIET_CUTOFF_MS, true)
          const discovery = await discoverFiles({
            rootDir: root,
            limit: 12,
            agent: 'codex',
            issues: [],
            extensions: ['.jsonl', '.zst'],
            statCache
          })
          const discovered = new Set(discovery.files.map((file) => file.path))
          const removed: string[] = []
          const retirement = await retireDeletedSessionSearchSources({
            store: {
              removeFile: (path) => {
                removed.push(path)
              }
            },
            paths: allPaths.filter((path) => !discovered.has(path)),
            roots: [root],
            discovered,
            listings: createVerifiedListings(statCache)
          })
          statCache.endPass()
          expect(discovery.files).toHaveLength(12)
          expect(removed).toEqual([])
          expect(retirement.unverifiable).toEqual([])
        },
        {
          n: 10,
          // 1 stat(root) + 1 lstat(2026) + 1 lstat(05) + 4 lstat(days); 0 readdirs, 0 file stats.
          ceiling: { fs: 7, rpc: 0, sql: 0 },
          io,
          cleanup: ({ root }) => rm(root, { recursive: true, force: true })
        }
      )
    } finally {
      io.restore()
    }
  })

  it('uses one stat per single-file Claude bucket with zero readdirs', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: PASS_NOW_MS })
    const io = countIo()
    const quietDate = new Date(QUIET_FILE_MS)
    try {
      await expectIoAtScale(
        async (size) => {
          const root = await mkdtemp(join(tmpdir(), 'orca-claude-buckets-perf-'))
          const committed = new Map<string, SessionCommittedStat>()
          const allPaths: string[] = []
          for (let i = 0; i < size; i += 1) {
            const bucket = join(root, `-Users-dev-worktree-${i}`)
            const sessionId = `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`
            await mkdir(join(bucket, sessionId), { recursive: true })
            const filePath = join(bucket, `${sessionId}.jsonl`)
            await writeFile(filePath, '{"type":"user"}\n')
            const fileDate = new Date(QUIET_FILE_MS + i * 1_000)
            await utimes(filePath, fileDate, fileDate)
            await recordCommittedStat(committed, filePath)
            await utimes(bucket, quietDate, quietDate)
            allPaths.push(filePath)
          }
          await utimes(root, quietDate, quietDate)

          const statCache = new SessionDiscoveryStatCache((path) => committed.get(path))
          statCache.beginPass(QUIET_CUTOFF_MS, false)
          const initial = await discoverFiles({
            rootDir: root,
            limit: 2,
            agent: 'claude',
            issues: [],
            extensions: ['.jsonl'],
            directoryPredicate: isClaudeProjectBucketDirectory,
            statCache
          })
          statCache.endPass()
          expect(initial.files).toHaveLength(2)
          return { root, allPaths, statCache }
        },
        async ({ root, allPaths, statCache }) => {
          statCache.beginPass(QUIET_CUTOFF_MS, true)
          const discovery = await discoverFiles({
            rootDir: root,
            limit: 2,
            agent: 'claude',
            issues: [],
            extensions: ['.jsonl'],
            directoryPredicate: isClaudeProjectBucketDirectory,
            statCache
          })
          const discovered = new Set(discovery.files.map((file) => file.path))
          const removed: string[] = []
          const retirement = await retireDeletedSessionSearchSources({
            store: {
              removeFile: (path) => {
                removed.push(path)
              }
            },
            paths: allPaths.filter((path) => !discovered.has(path)),
            roots: [root],
            discovered,
            listings: createVerifiedListings(statCache)
          })
          statCache.endPass()
          expect(discovery.files).toHaveLength(2)
          expect(removed).toEqual([])
          expect(retirement.unverifiable).toEqual([])
        },
        {
          n: 5,
          // 1 stat(root) + N lstat(bucket); 0 readdirs and 0 file stats (vs 3N - 1 before).
          ceiling: (size) => ({ fs: size === 5 ? 6 : 51, rpc: 0, sql: 0 }),
          io,
          cleanup: ({ root }) => rm(root, { recursive: true, force: true })
        }
      )
    } finally {
      io.restore()
    }
  })

  it('invalidates on creates, deletes, appends, mode changes, symlinks, and aborts', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: PASS_NOW_MS })
    const root = await mkdtemp(join(tmpdir(), 'orca-layout-invalidation-'))
    const quietDate = new Date(QUIET_FILE_MS)
    const activeDate = new Date(QUIET_CUTOFF_MS + 60_000)
    try {
      const bucketA = join(root, '-Users-dev-a')
      const bucketB = join(root, '-Users-dev-b')
      await mkdir(bucketA, { recursive: true })
      await mkdir(bucketB, { recursive: true })
      const quietFile = join(bucketA, 'quiet.jsonl')
      const activeFile = join(bucketA, 'active.jsonl')
      const removableFile = join(bucketB, 'removable.jsonl')
      await writeFile(quietFile, '{"a":1}\n')
      await writeFile(activeFile, '{"b":1}\n')
      await writeFile(removableFile, '{"c":1}\n')
      await utimes(quietFile, quietDate, quietDate)
      await utimes(activeFile, activeDate, activeDate)
      await utimes(removableFile, quietDate, quietDate)
      await utimes(bucketA, quietDate, quietDate)
      await utimes(bucketB, quietDate, quietDate)
      await utimes(root, quietDate, quietDate)

      const committed = new Map<string, SessionCommittedStat>()
      await recordCommittedStat(committed, quietFile)
      await recordCommittedStat(committed, activeFile)
      await recordCommittedStat(committed, removableFile)

      const statCache = new SessionDiscoveryStatCache((path) => committed.get(path))
      const runDiscover = (cache: SessionDiscoveryStatCache, signal?: AbortSignal) =>
        discoverFiles({
          rootDir: root,
          limit: 20,
          agent: 'claude',
          issues: [],
          extensions: ['.jsonl'],
          directoryPredicate: isClaudeProjectBucketDirectory,
          statCache: cache,
          signal
        })

      // Pass 1: warm layouts.
      statCache.beginPass(QUIET_CUTOFF_MS, false)
      await runDiscover(statCache)
      statCache.endPass()

      // Active in-place append is restatted while unchanged bucketA skips readdir and quiet stats.
      const extraLine = '{"b":2}\n'
      const expectedBytes = Buffer.byteLength('{"b":1}\n') + Buffer.byteLength(extraLine)
      await appendFile(activeFile, extraLine)
      await utimes(activeFile, activeDate, activeDate)
      const io = countIo()
      try {
        const before = io.read()
        statCache.beginPass(QUIET_CUTOFF_MS, true)
        const afterAppend = await runDiscover(statCache)
        statCache.endPass()
        expect(afterAppend.files.find((file) => file.path === activeFile)?.sizeBytes).toBe(
          expectedBytes
        )
        // 1 stat(root) + 2 lstat(buckets) + 1 stat(activeFile); 0 readdirs, 0 quiet file stats.
        expect(io.delta(before)).toEqual({ fs: 4, rpc: 0, sql: 0 })
      } finally {
        io.restore()
      }

      // Creating or deleting a file invalidates its bucket and retires the deleted row.
      const createdFile = join(bucketA, 'created.jsonl')
      await writeFile(createdFile, '{"new":true}\n')
      await unlink(removableFile)
      statCache.beginPass(QUIET_CUTOFF_MS, true)
      const afterMutate = await runDiscover(statCache)
      const discovered = new Set(afterMutate.files.map((file) => file.path))
      const removed: string[] = []
      await retireDeletedSessionSearchSources({
        store: {
          removeFile: (path) => {
            removed.push(path)
          }
        },
        paths: [removableFile],
        roots: [root],
        discovered,
        listings: createVerifiedListings(statCache)
      })
      statCache.endPass()
      expect(discovered.has(createdFile)).toBe(true)
      expect(discovered.has(removableFile)).toBe(false)
      expect(removed).toEqual([removableFile])

      // Aborted pass must not commit or expose verified layouts.
      const controller = new AbortController()
      controller.abort()
      statCache.beginPass(QUIET_CUTOFF_MS, true)
      await expect(runDiscover(statCache, controller.signal)).rejects.toThrow()
      expect(statCache.verifiedDirectoryNames(bucketA)).toBeUndefined()

      // Per-instance isolation: a fresh cache must not reuse layouts before observing them.
      const freshCache = new SessionDiscoveryStatCache((path) => committed.get(path))
      freshCache.beginPass(QUIET_CUTOFF_MS, true)
      expect(freshCache.canProbeDirectoryLayout(root)).toBe(false)
      await runDiscover(freshCache)
      freshCache.endPass()
      expect(freshCache.canProbeDirectoryLayout(root)).toBe(true)

      if (process.platform !== 'win32') {
        // Re-settle bucketB and warm a fresh cache so mode change alone causes invalidation.
        await utimes(bucketB, quietDate, quietDate)
        await utimes(root, quietDate, quietDate)
        const modeCache = new SessionDiscoveryStatCache((path) => committed.get(path))
        modeCache.beginPass(QUIET_CUTOFF_MS, false)
        await runDiscover(modeCache)
        modeCache.endPass()

        const beforeMode = await stat(bucketB)
        const nextMode = (beforeMode.mode & 0o777) === 0o700 ? 0o750 : 0o700
        await chmod(bucketB, nextMode)
        const afterMode = await stat(bucketB)
        modeCache.beginPass(QUIET_CUTOFF_MS, true)
        expect(
          modeCache.reuseDirectoryLayout(bucketB, {
            dev: afterMode.dev,
            ino: afterMode.ino,
            mtimeMs: beforeMode.mtimeMs,
            ctimeMs: afterMode.ctimeMs,
            mode: afterMode.mode
          })
        ).toBeUndefined()
        modeCache.endPass()

        // Replacing a cached child directory with a symlink must not traverse the symlink target.
        const outside = await mkdtemp(join(tmpdir(), 'orca-layout-outside-'))
        try {
          await writeFile(join(outside, 'secret.jsonl'), '{"secret":true}\n')
          await rm(bucketB, { recursive: true, force: true })
          await symlink(outside, bucketB)
          expect(await directoryIdentity(bucketB, false)).toBe('not-directory')
          modeCache.beginPass(QUIET_CUTOFF_MS, true)
          const afterSymlink = await runDiscover(modeCache)
          modeCache.endPass()
          expect(afterSymlink.files.some((file) => file.path.endsWith('secret.jsonl'))).toBe(false)
        } finally {
          await rm(outside, { recursive: true, force: true })
        }
      }
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('restats replaced dirs preserving mtimeMs and re-reads before retiring', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: PASS_NOW_MS })
    const root = await mkdtemp(join(tmpdir(), 'orca-layout-safety-'))
    const quietDate = new Date(QUIET_FILE_MS)
    try {
      const bucket = join(root, '-Users-dev-replaced')
      await mkdir(bucket, { recursive: true })
      const sessionFile = join(bucket, 'session.jsonl')
      await writeFile(sessionFile, '{"v":1}\n')
      await utimes(sessionFile, quietDate, quietDate)
      await utimes(bucket, quietDate, quietDate)
      await utimes(root, quietDate, quietDate)

      const committed = new Map<string, SessionCommittedStat>()
      await recordCommittedStat(committed, sessionFile)
      const statCache = new SessionDiscoveryStatCache((path) => committed.get(path))
      const discover = () =>
        discoverFiles({
          rootDir: root,
          limit: 20,
          agent: 'claude',
          issues: [],
          extensions: ['.jsonl'],
          directoryPredicate: isClaudeProjectBucketDirectory,
          statCache
        })

      statCache.beginPass(QUIET_CUTOFF_MS, false)
      await discover()
      statCache.endPass()

      // Replace bucket with a new directory holding a larger file while preserving dir mtimeMs.
      const replacementDir = join(root, '.replacement-bucket')
      await mkdir(replacementDir, { recursive: true })
      const replacementBody = '{"v":2,"payload":"replaced-directory"}\n'
      const replacementFile = join(replacementDir, 'session.jsonl')
      await writeFile(replacementFile, replacementBody)
      await utimes(replacementFile, quietDate, quietDate)
      const beforeBucket = await stat(bucket)
      await rm(bucket, { recursive: true, force: true })
      await rename(replacementDir, bucket)
      await utimes(bucket, quietDate, quietDate)
      await utimes(root, quietDate, quietDate)
      const afterBucket = await stat(bucket)
      expect(afterBucket.mtimeMs).toBe(beforeBucket.mtimeMs)
      expect(afterBucket.ino).not.toBe(beforeBucket.ino)

      statCache.beginPass(QUIET_CUTOFF_MS, true)
      const afterReplace = await discover()
      statCache.endPass()
      expect(afterReplace.files.find((file) => file.path === sessionFile)?.sizeBytes).toBe(
        Buffer.byteLength(replacementBody)
      )

      // Recreating an absent file between discovery and retirement must keep its row live.
      const recreatedFile = join(bucket, 'recreated.jsonl')
      const deletedFile = join(bucket, 'deleted.jsonl')
      statCache.beginPass(QUIET_CUTOFF_MS, false)
      const beforeRecreate = await discover()
      expect(statCache.verifiedDirectoryNames(bucket)?.has('recreated.jsonl')).toBe(false)
      await writeFile(recreatedFile, '{"recreated":true}\n')
      const discovered = new Set(beforeRecreate.files.map((file) => file.path))
      const removed: string[] = []
      const retirement = await retireDeletedSessionSearchSources({
        store: {
          removeFile: (path) => {
            removed.push(path)
          }
        },
        paths: [recreatedFile, deletedFile],
        roots: [root],
        discovered,
        listings: createVerifiedListings(statCache)
      })
      statCache.endPass()
      expect(removed).toEqual([deletedFile])
      expect(retirement.unverifiable).toEqual([])
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })
})
