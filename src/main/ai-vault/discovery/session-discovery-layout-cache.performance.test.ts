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
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { countIo, expectIoAtScale } from '#shared/testing/operation-count.test-support'
import * as wslFs from '../../native-chat/transcript-filesystem/wsl-transcript-fs-access'
import Database from '../../sqlite/sync-database'
import type * as OrcaJournalWorker from '../scanners/orca-journal/session-scanner-orca-journal-worker'

vi.mock('../scanners/orca-journal/session-scanner-orca-journal-worker', async (importOriginal) => {
  const actual = await importOriginal<typeof OrcaJournalWorker>()
  const { handleOrcaJournalSqliteRequest } =
    await import('../scanners/orca-journal/session-scanner-orca-journal-sqlite-dispatch')
  const { inProcessWorker } = await import('../../worker-threads/in-process-worker.test-fixture')
  const client = new actual.OrcaJournalSqliteWorkerClient({
    workerFactory: inProcessWorker(handleOrcaJournalSqliteRequest).factory
  })
  return {
    ...actual,
    getOrcaJournalSqliteClient: async () => client,
    discoverOrcaJournalRowsViaWorker: (args: Parameters<typeof client.discover>[0]) =>
      client.discover(args),
    parseOrcaJournalSessionViaWorker: (args: Parameters<typeof client.parse>[0]) =>
      client.parse(args),
    captureOrcaJournalSessionViaWorker: (args: Parameters<typeof client.capture>[0]) =>
      client.capture(args)
  }
})

import {
  SessionSearchDirectoryListings,
  withVerifiedDirectoryListings
} from '../../ai-vault-search/discovery/session-search-directory-listings'
import { retireDeletedSessionSearchSources } from '../../ai-vault-search/discovery/session-search-deleted-sources'
import { isolatedScanRoots } from '../scanner-fixtures/session-scanner-test-fixtures'
import { isClaudeProjectBucketDirectory } from '../scanners/claude/claude-project-dir-encoding'
import { GROK_AGENT_SOURCE } from '../scanners/grok/session-scanner-grok-sources'
import {
  makeRecord,
  seedJournalDb
} from '../scanners/orca-journal/session-scanner-orca-journal-seed.test-fixture'
import {
  SessionDiscoveryStatCache,
  type SessionCommittedStat
} from './session-discovery-stat-cache'
import { directoryIdentity } from './session-file-observation'
import { discoverFiles } from './session-scanner-discovery'
import { discoverAiVaultSessionSources } from './session-scanner-source-discovery'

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

  it('restats quiet Claude, Codex, Pi, and OMP-in-Pi chats on active journal rows', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: PASS_NOW_MS })
    const root = await mkdtemp(join(tmpdir(), 'orca-layout-journal-bypass-'))
    const quietDate = new Date(QUIET_FILE_MS)
    try {
      const roots = isolatedScanRoots(root)
      const claudeId = '00000000-0000-4000-8000-000000000011'
      const codexId = '01955555-1111-7222-8333-444444444411'
      const ompId = 'omp-active-11'
      const stamp = '2026-05-01T10-00-00'
      const activeFiles = {
        claude: join(roots.claudeProjectsDir, '-work-active', `${claudeId}.jsonl`),
        codex: join(
          roots.codexSessionsDir,
          '2026',
          '05',
          '01',
          `rollout-${stamp}-${codexId}.jsonl`
        ),
        pi: join(roots.piSessionsDir, '--pi-a--', `${stamp}-000Z_pi-a.jsonl`),
        omp: join(roots.piSessionsDir, '--omp-a--', `${stamp}-000Z_${ompId}.jsonl`)
      }
      const quietFiles = [
        join(roots.claudeProjectsDir, '-work-quiet', '00000000-0000-4000-8000-000000000022.jsonl'),
        join(
          roots.codexSessionsDir,
          '2026',
          '05',
          '02',
          `rollout-${stamp}-01955555-1111-7222-8333-444444444422.jsonl`
        ),
        join(roots.piSessionsDir, '--pi-q--', `${stamp}-000Z_pi-q.jsonl`),
        join(roots.piSessionsDir, '--omp-q--', `${stamp}-000Z_omp-quiet-22.jsonl`)
      ]
      const watchedRoots = [roots.claudeProjectsDir, roots.codexSessionsDir, roots.piSessionsDir]
      const committed = new Map<string, SessionCommittedStat>()
      for (const filePath of [...Object.values(activeFiles), ...quietFiles]) {
        await mkdir(dirname(filePath), { recursive: true })
        await writeFile(filePath, '{"type":"user"}\n')
        await utimes(filePath, quietDate, quietDate)
        await recordCommittedStat(committed, filePath)
      }
      for (const dir of [
        ...Object.values(activeFiles).map((p) => dirname(p)),
        ...quietFiles.map((p) => dirname(p)),
        join(roots.codexSessionsDir, '2026', '05'),
        join(roots.codexSessionsDir, '2026'),
        ...watchedRoots
      ]) {
        await utimes(dir, quietDate, quietDate)
      }
      const chat = (
        sessionId: string,
        provider: 'claude' | 'codex' | 'pi' | 'omp',
        transport: 'claude-sdk' | 'codex-app-server' | 'jsonl-rpc' | 'acp',
        nativeId: string
      ) => ({
        record: makeRecord({
          sessionId,
          provider,
          workspaceId: 'ws-1',
          createdAt: QUIET_FILE_MS,
          handle: { transport, agent: provider, nativeId }
        }),
        lastActivityAt: QUIET_FILE_MS,
        lastSequence: 1,
        messages: [{ itemId: 'm1', ordinal: 1, role: 'user' as const, text: 'quiet' }]
      })
      seedJournalDb(roots.orcaJournalDbPath, [
        chat('chat-claude', 'claude', 'claude-sdk', claudeId),
        chat('chat-codex', 'codex', 'codex-app-server', codexId),
        chat('chat-pi', 'pi', 'jsonl-rpc', activeFiles.pi),
        chat('chat-omp', 'omp', 'acp', ompId)
      ])

      const statCache = new SessionDiscoveryStatCache((path) => committed.get(path))
      const runPass = async (reuse: boolean) => {
        statCache.beginPass(QUIET_CUTOFF_MS, reuse)
        const discoveries = await discoverAiVaultSessionSources({
          options: {
            ...roots,
            antigravityAppHome: root,
            includeAntigravityIdeSessions: false,
            statCache
          },
          limitPerAgent: 20,
          issues: []
        })
        statCache.endPass()
        return new Map(discoveries.flatMap((d) => d.files.map((f) => [f.path, f])))
      }
      await runPass(false)

      const extraLine = '{"type":"assistant","text":"resumed-needle"}\n'
      const expectedBytes = Buffer.byteLength('{"type":"user"}\n') + Buffer.byteLength(extraLine)
      for (const filePath of Object.values(activeFiles)) {
        await appendFile(filePath, extraLine)
      }

      const statSpy = vi.spyOn(wslFs, 'wslGatedStat')
      const readdirSpy = vi.spyOn(wslFs, 'wslGatedReaddir')
      const isWatched = (p: string) => watchedRoots.some((r) => p.startsWith(r))
      const watchedFileStats = () =>
        statSpy.mock.calls.filter(([p]) => isWatched(p) && p.endsWith('.jsonl')).map(([p]) => p)
      const watchedReaddirs = () => readdirSpy.mock.calls.filter(([p]) => isWatched(p))

      await runPass(true)
      expect(watchedFileStats()).toHaveLength(0)
      expect(watchedReaddirs()).toHaveLength(0)

      const activeAt = QUIET_CUTOFF_MS + 1_000
      const db = new Database(roots.orcaJournalDbPath)
      try {
        db.prepare('UPDATE journal_chat_state SET last_activity_at = ?').run(activeAt)
      } finally {
        db.close()
      }
      statSpy.mockClear()
      readdirSpy.mockClear()
      const afterActive = await runPass(true)
      expect(watchedReaddirs()).toHaveLength(0)
      expect(watchedFileStats().sort()).toEqual(Object.values(activeFiles).sort())
      for (const filePath of Object.values(activeFiles)) {
        expect(afterActive.get(filePath)?.sizeBytes).toBe(expectedBytes)
      }
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('walks cached single-file dirs without blocking on pending bypassStatReuse', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: PASS_NOW_MS })
    const root = await mkdtemp(join(tmpdir(), 'orca-layout-nonblocking-'))
    const quietDate = new Date(QUIET_FILE_MS)
    try {
      const activeDir = join(root, '-Users-dev-active')
      const quietDir = join(root, '-Users-dev-quiet')
      const activeFile = join(activeDir, 'active.jsonl')
      const quietFile = join(quietDir, 'quiet.jsonl')
      const committed = new Map<string, SessionCommittedStat>()
      for (const filePath of [activeFile, quietFile]) {
        await mkdir(dirname(filePath), { recursive: true })
        await writeFile(filePath, '{"v":1}\n')
        await utimes(filePath, quietDate, quietDate)
        await recordCommittedStat(committed, filePath)
        await utimes(dirname(filePath), quietDate, quietDate)
      }
      await utimes(root, quietDate, quietDate)

      const statCache = new SessionDiscoveryStatCache((path) => committed.get(path))
      const runDiscover = (bypassStatReuse?: Promise<((path: string) => boolean) | null>) =>
        discoverFiles({
          rootDir: root,
          limit: 10,
          agent: 'claude',
          issues: [],
          extensions: ['.jsonl'],
          directoryPredicate: isClaudeProjectBucketDirectory,
          statCache,
          bypassStatReuse
        })
      statCache.beginPass(QUIET_CUTOFF_MS, false)
      await runDiscover()
      statCache.endPass()

      const extraLine = '{"v":2}\n'
      const expectedBytes = Buffer.byteLength('{"v":1}\n') + Buffer.byteLength(extraLine)
      await appendFile(activeFile, extraLine)

      let resolveBypass!: (fn: ((path: string) => boolean) | null) => void
      const bypassStatReuse = new Promise<((path: string) => boolean) | null>((resolve) => {
        resolveBypass = resolve
      })
      const lstatSpy = vi.spyOn(wslFs, 'wslGatedLstat')
      const statSpy = vi.spyOn(wslFs, 'wslGatedStat')
      const readdirSpy = vi.spyOn(wslFs, 'wslGatedReaddir')
      const bucketLstats = () =>
        lstatSpy.mock.calls.filter(([p]) => p === activeDir || p === quietDir)
      const fileStats = () =>
        statSpy.mock.calls.filter(([p]) => p.endsWith('.jsonl')).map(([p]) => p)
      statCache.beginPass(QUIET_CUTOFF_MS, true)
      const pending = runDiscover(bypassStatReuse)
      await vi.waitFor(() => {
        expect(bucketLstats()).toHaveLength(2)
      })
      expect(fileStats()).toEqual([])

      resolveBypass((path) => path === activeFile)
      const result = await pending
      statCache.endPass()
      expect(readdirSpy.mock.calls.filter(([p]) => p.startsWith(root))).toHaveLength(0)
      expect(fileStats()).toEqual([activeFile])
      const quietBytes = committed.get(quietFile)?.sizeBytes
      expect(result.files.find((f) => f.path === activeFile)?.sizeBytes).toBe(expectedBytes)
      expect(result.files.find((f) => f.path === quietFile)?.sizeBytes).toBe(quietBytes)
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('reuses quiet unindexed Codex twins with zero file stats or committed lookups', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: PASS_NOW_MS })
    const io = countIo()
    const quietDate = new Date(QUIET_FILE_MS)
    const dayNames = ['01', '02', '03', '04'] as const
    try {
      await expectIoAtScale(
        async (size) => {
          const root = await mkdtemp(join(tmpdir(), 'orca-codex-twins-layout-perf-'))
          const monthDir = join(root, '2026', '05')
          const committed = new Map<string, SessionCommittedStat>()
          let committedLookups = 0
          for (const [dayIndex, day] of dayNames.entries()) {
            const dayDir = join(monthDir, day)
            await mkdir(dayDir, { recursive: true })
            for (let i = 0; i < size; i += 1) {
              const stem = `rollout-2026-05-${day}-${i}`
              const jsonlPath = join(dayDir, `${stem}.jsonl`)
              const twinPath = join(dayDir, `${stem}.jsonl.zst`)
              const fileDate = new Date(QUIET_FILE_MS + (dayIndex * size + i) * 100)
              await writeFile(jsonlPath, '{"type":"session_meta"}\n')
              await writeFile(twinPath, 'zst-compressed-twin')
              await utimes(jsonlPath, fileDate, fileDate)
              await utimes(twinPath, fileDate, fileDate)
              // Only the preferred .jsonl is indexed; compressed twins stay unindexed.
              await recordCommittedStat(committed, jsonlPath)
            }
            await utimes(dayDir, quietDate, quietDate)
          }
          await utimes(monthDir, quietDate, quietDate)
          await utimes(dirname(monthDir), quietDate, quietDate)
          await utimes(root, quietDate, quietDate)

          const statCache = new SessionDiscoveryStatCache((path) => {
            committedLookups += 1
            return committed.get(path)
          })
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
          committedLookups = 0
          return { root, statCache, readLookups: () => committedLookups }
        },
        async ({ root, statCache, readLookups }) => {
          statCache.beginPass(QUIET_CUTOFF_MS, true)
          const discovery = await discoverFiles({
            rootDir: root,
            limit: 12,
            agent: 'codex',
            issues: [],
            extensions: ['.jsonl', '.zst'],
            statCache
          })
          statCache.endPass()
          expect(discovery.files).toHaveLength(12)
          expect(readLookups()).toBe(0)
        },
        {
          n: 10,
          // 1 stat(root) + 1 lstat(2026) + 1 lstat(05) + 4 lstat(days); 0 file stats.
          ceiling: { fs: 7, rpc: 0, sql: 0 },
          io,
          cleanup: ({ root }) => rm(root, { recursive: true, force: true })
        }
      )
    } finally {
      io.restore()
    }
  })

  it('tracks deferred active writes, quiet promotion, and aborted stat updates', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: PASS_NOW_MS })
    const root = await mkdtemp(join(tmpdir(), 'orca-layout-stat-transitions-'))
    const quietDate = new Date(QUIET_FILE_MS)
    const activeMs = QUIET_CUTOFF_MS + 60_000
    const activeDate = new Date(activeMs)
    try {
      const bucket = join(root, '-Users-dev-transitions')
      await mkdir(bucket, { recursive: true })
      const deferredFile = join(bucket, 'deferred.jsonl')
      await writeFile(deferredFile, '{"v":1}\n')
      await utimes(deferredFile, quietDate, quietDate)
      const committed = new Map<string, SessionCommittedStat>()
      await recordCommittedStat(committed, deferredFile)

      // In-place active write while committed row still holds the older quiet stat.
      const activeBody = '{"v":1}\n{"v":2,"active":true}\n'
      await writeFile(deferredFile, activeBody)
      await utimes(deferredFile, activeDate, activeDate)
      await utimes(bucket, quietDate, quietDate)
      await utimes(root, quietDate, quietDate)

      let committedLookups = 0
      const statCache = new SessionDiscoveryStatCache((path) => {
        committedLookups += 1
        return committed.get(path)
      })
      const runPass = async (cutoffMs: number, reuse: boolean, commit = true) => {
        statCache.beginPass(cutoffMs, reuse)
        const result = await discoverFiles({
          rootDir: root,
          limit: 10,
          agent: 'claude',
          issues: [],
          extensions: ['.jsonl'],
          directoryPredicate: isClaudeProjectBucketDirectory,
          statCache
        })
        if (commit) {
          statCache.endPass()
        }
        return result
      }

      expect((await runPass(QUIET_CUTOFF_MS, false)).files[0]?.sizeBytes).toBe(
        Buffer.byteLength(activeBody)
      )

      // Must still restat deferredFile rather than reusing the stale committed row.
      const appendedLine = '{"v":3}\n'
      const appendedBytes = Buffer.byteLength(activeBody) + Buffer.byteLength(appendedLine)
      await appendFile(deferredFile, appendedLine)
      await utimes(deferredFile, activeDate, activeDate)
      committedLookups = 0
      expect((await runPass(QUIET_CUTOFF_MS, true)).files[0]?.sizeBytes).toBe(appendedBytes)
      expect(committedLookups).toBe(0)

      // Observing a newly quiet file without endPass() must not commit its transition.
      const laterCutoff = activeMs + 60_000
      await runPass(laterCutoff, true, false)

      const io = countIo()
      try {
        const beforeUncommitted = io.read()
        expect((await runPass(laterCutoff, true)).files[0]?.sizeBytes).toBe(appendedBytes)
        expect(io.delta(beforeUncommitted)).toEqual({ fs: 3, rpc: 0, sql: 0 })

        const beforeReused = io.read()
        expect((await runPass(laterCutoff, true)).files[0]?.sizeBytes).toBe(appendedBytes)
        expect(io.delta(beforeReused)).toEqual({ fs: 2, rpc: 0, sql: 0 })
        expect(committedLookups).toBe(0)

        const beforeCutoffBack = io.read()
        await runPass(activeMs - 1_000, true)
        expect(io.delta(beforeCutoffBack)).toEqual({ fs: 3, rpc: 0, sql: 0 })
      } finally {
        io.restore()
      }
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('caches directory layouts for sidecar agents while always restatting sidecars', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: PASS_NOW_MS })
    const io = countIo()
    const quietDate = new Date(QUIET_FILE_MS)
    const readdirSpy = vi.spyOn(wslFs, 'wslGatedReaddir')
    try {
      await expectIoAtScale(
        async (size) => {
          const base = await mkdtemp(join(tmpdir(), 'orca-sidecar-layout-perf-'))
          const root = join(base, 'projects')
          const metaRoot = join(base, 'meta')
          await mkdir(root, { recursive: true })
          await mkdir(metaRoot, { recursive: true })
          const committed = new Map<string, SessionCommittedStat>()
          const metaByTranscript = new Map<string, string>()
          const allPaths: string[] = []
          let committedLookups = 0
          for (let i = 0; i < size; i += 1) {
            const projectDir = join(root, `project-${i}`)
            const transcriptsDir = join(projectDir, 'agent-transcripts')
            const chatDir = join(transcriptsDir, `chat-${i}`)
            await mkdir(chatDir, { recursive: true })
            const filePath = join(chatDir, `chat-${i}.jsonl`)
            const metaPath = join(metaRoot, `chat-${i}.meta.json`)
            await writeFile(filePath, '{"type":"user"}\n')
            await writeFile(metaPath, '{"title":"initial"}\n')
            const fileDate = new Date(QUIET_FILE_MS + i * 1_000)
            await utimes(filePath, fileDate, fileDate)
            await utimes(metaPath, quietDate, quietDate)
            await recordCommittedStat(committed, filePath)
            await utimes(chatDir, quietDate, quietDate)
            await utimes(transcriptsDir, quietDate, quietDate)
            await utimes(projectDir, quietDate, quietDate)
            metaByTranscript.set(filePath, metaPath)
            allPaths.push(filePath)
          }
          await utimes(root, quietDate, quietDate)

          const statCache = new SessionDiscoveryStatCache((path) => {
            committedLookups += 1
            return committed.get(path)
          })
          const contentDependencyPath = (filePath: string) =>
            Promise.resolve(metaByTranscript.get(filePath))
          statCache.beginPass(QUIET_CUTOFF_MS, false)
          const initial = await discoverFiles({
            rootDir: root,
            limit: 2,
            agent: 'cursor',
            issues: [],
            extensions: ['.jsonl'],
            contentDependencyPath,
            statCache
          })
          statCache.endPass()
          expect(initial.files).toHaveLength(2)
          committedLookups = 0
          return {
            base,
            root,
            allPaths,
            contentDependencyPath,
            statCache,
            readLookups: () => committedLookups
          }
        },
        async ({ root, allPaths, contentDependencyPath, statCache, readLookups }) => {
          readdirSpy.mockClear()
          statCache.beginPass(QUIET_CUTOFF_MS, true)
          const discovery = await discoverFiles({
            rootDir: root,
            limit: 2,
            agent: 'cursor',
            issues: [],
            extensions: ['.jsonl'],
            contentDependencyPath,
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
          expect(readdirSpy).not.toHaveBeenCalled()
          expect(readLookups()).toBe(0)
        },
        {
          n: 5,
          // 1 stat(root) + 3N lstat(dirs) + 2N stat(file+sidecar); 0 readdirs, 0 retirement reads.
          ceiling: (size) => ({ fs: 5 * size + 1, rpc: 0, sql: 0 }),
          io,
          cleanup: ({ base }) => rm(base, { recursive: true, force: true })
        }
      )
    } finally {
      io.restore()
    }
  })

  it('skips readdir and file stats for legacy Grok summaries on cached layouts', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: PASS_NOW_MS })
    const io = countIo()
    const quietDate = new Date(QUIET_FILE_MS)
    const readdirSpy = vi.spyOn(wslFs, 'wslGatedReaddir')
    try {
      await expectIoAtScale(
        async (size) => {
          const root = await mkdtemp(join(tmpdir(), 'orca-grok-layout-perf-'))
          const groupDir = join(root, 'workspace-a')
          const committed = new Map<string, SessionCommittedStat>()
          const allPaths: string[] = []
          let committedLookups = 0
          for (let i = 0; i < size; i += 1) {
            const sessionDir = join(groupDir, `sess-${i}`)
            await mkdir(sessionDir, { recursive: true })
            const summaryPath = join(sessionDir, 'summary.json')
            const historyPath = join(sessionDir, 'chat_history.jsonl')
            await writeFile(summaryPath, '{"info":{"id":"s"}}\n')
            await writeFile(historyPath, '{"type":"user","content":"hi"}\n')
            const fileDate = new Date(QUIET_FILE_MS + i * 1_000)
            await utimes(summaryPath, fileDate, fileDate)
            await utimes(historyPath, fileDate, fileDate)
            await recordCommittedStat(committed, summaryPath)
            await utimes(sessionDir, quietDate, quietDate)
            allPaths.push(summaryPath)
          }
          await utimes(groupDir, quietDate, quietDate)
          await utimes(root, quietDate, quietDate)

          const statCache = new SessionDiscoveryStatCache((path) => {
            committedLookups += 1
            return committed.get(path)
          })
          statCache.beginPass(QUIET_CUTOFF_MS, false)
          const initial = await discoverFiles({
            rootDir: root,
            limit: 2,
            agent: 'grok',
            issues: [],
            extensions: [...GROK_AGENT_SOURCE.extensions],
            directoryPredicate: GROK_AGENT_SOURCE.directoryPredicate,
            filePredicate: GROK_AGENT_SOURCE.filePredicate,
            contentDependencyPath: GROK_AGENT_SOURCE.contentDependencyPath,
            hasContentDependency: GROK_AGENT_SOURCE.hasContentDependency,
            statCache
          })
          statCache.endPass()
          expect(initial.files).toHaveLength(2)
          committedLookups = 0
          return { root, allPaths, statCache, readLookups: () => committedLookups }
        },
        async ({ root, allPaths, statCache, readLookups }) => {
          readdirSpy.mockClear()
          statCache.beginPass(QUIET_CUTOFF_MS, true)
          const discovery = await discoverFiles({
            rootDir: root,
            limit: 2,
            agent: 'grok',
            issues: [],
            extensions: [...GROK_AGENT_SOURCE.extensions],
            directoryPredicate: GROK_AGENT_SOURCE.directoryPredicate,
            filePredicate: GROK_AGENT_SOURCE.filePredicate,
            contentDependencyPath: GROK_AGENT_SOURCE.contentDependencyPath,
            hasContentDependency: GROK_AGENT_SOURCE.hasContentDependency,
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
          expect(readdirSpy).not.toHaveBeenCalled()
          expect(readLookups()).toBe(0)
        },
        {
          n: 5,
          // 1 stat(root) + 1 lstat(group) + N lstat(session); 0 readdirs, 0 file stats.
          ceiling: (size) => ({ fs: size + 2, rpc: 0, sql: 0 }),
          io,
          cleanup: ({ root }) => rm(root, { recursive: true, force: true })
        }
      )
    } finally {
      io.restore()
    }
  })

  it('detects sidecar edits on cached layouts and active Grok journal rows', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: PASS_NOW_MS })
    const root = await mkdtemp(join(tmpdir(), 'orca-sidecar-layout-freshness-'))
    const quietDate = new Date(QUIET_FILE_MS)
    const readdirSpy = vi.spyOn(wslFs, 'wslGatedReaddir')
    try {
      // Async sidecar-only agent (Cursor-style): cached layout still detects sidecar writes.
      const cursorRoot = join(root, 'cursor-projects')
      const cursorChatDir = join(cursorRoot, 'proj-a', 'agent-transcripts', 'chat-1')
      const cursorFile = join(cursorChatDir, 'chat-1.jsonl')
      const cursorMeta = join(root, 'cursor-meta', 'chat-1.meta.json')
      await mkdir(cursorChatDir, { recursive: true })
      await mkdir(dirname(cursorMeta), { recursive: true })
      await writeFile(cursorFile, '{"type":"user"}\n')
      await writeFile(cursorMeta, '{"title":"before"}\n')
      await utimes(cursorFile, quietDate, quietDate)
      await utimes(cursorMeta, quietDate, quietDate)
      await utimes(cursorChatDir, quietDate, quietDate)
      await utimes(dirname(cursorChatDir), quietDate, quietDate)
      await utimes(dirname(dirname(cursorChatDir)), quietDate, quietDate)
      await utimes(cursorRoot, quietDate, quietDate)

      const cursorCache = new SessionDiscoveryStatCache(() => undefined)
      const runCursor = async (reuse: boolean) => {
        cursorCache.beginPass(QUIET_CUTOFF_MS, reuse)
        const result = await discoverFiles({
          rootDir: cursorRoot,
          limit: 10,
          agent: 'cursor',
          issues: [],
          extensions: ['.jsonl'],
          contentDependencyPath: () => Promise.resolve(cursorMeta),
          statCache: cursorCache
        })
        cursorCache.endPass()
        return result
      }
      const beforeCursorEdit = await runCursor(false)
      expect(beforeCursorEdit.files[0]?.sidecar).toMatchObject({
        path: cursorMeta,
        sizeBytes: Buffer.byteLength('{"title":"before"}\n')
      })

      const updatedCursorMeta = '{"title":"after-sidecar-edit"}\n'
      await writeFile(cursorMeta, updatedCursorMeta)
      readdirSpy.mockClear()
      const afterCursorEdit = await runCursor(true)
      expect(readdirSpy).not.toHaveBeenCalled()
      expect(afterCursorEdit.files[0]?.sidecar).toMatchObject({
        path: cursorMeta,
        sizeBytes: Buffer.byteLength(updatedCursorMeta)
      })

      // Mixed Grok source: agent-host transcripts always restat meta.json on cached layouts.
      const hostProjects = join(root, 'agent-host', 'projects')
      const hostId = 'grok-host-1'
      const hostDir = join(hostProjects, 'proj-a', 'agent-transcripts', hostId)
      const hostFile = join(hostDir, `${hostId}.jsonl`)
      const hostMeta = join(root, 'agent-host', 'sessions', hostId, 'meta.json')
      await mkdir(hostDir, { recursive: true })
      await mkdir(dirname(hostMeta), { recursive: true })
      await writeFile(hostFile, '{"type":"user"}\n')
      await writeFile(hostMeta, '{"title":"v1"}\n')
      await utimes(hostFile, quietDate, quietDate)
      await utimes(hostMeta, quietDate, quietDate)
      await utimes(hostDir, quietDate, quietDate)
      await utimes(dirname(hostDir), quietDate, quietDate)
      await utimes(dirname(dirname(hostDir)), quietDate, quietDate)
      await utimes(hostProjects, quietDate, quietDate)

      const hostCache = new SessionDiscoveryStatCache(() => undefined)
      const runHost = async (reuse: boolean) => {
        hostCache.beginPass(QUIET_CUTOFF_MS, reuse)
        const result = await discoverFiles({
          rootDir: hostProjects,
          limit: 10,
          agent: 'grok',
          issues: [],
          extensions: [...GROK_AGENT_SOURCE.extensions],
          directoryPredicate: GROK_AGENT_SOURCE.directoryPredicate,
          filePredicate: GROK_AGENT_SOURCE.filePredicate,
          contentDependencyPath: GROK_AGENT_SOURCE.contentDependencyPath,
          hasContentDependency: GROK_AGENT_SOURCE.hasContentDependency,
          statCache: hostCache
        })
        hostCache.endPass()
        return result
      }
      const beforeHostEdit = await runHost(false)
      expect(beforeHostEdit.files[0]?.sidecar).toMatchObject({
        path: hostMeta,
        sizeBytes: Buffer.byteLength('{"title":"v1"}\n')
      })

      const updatedHostMeta = '{"title":"v2-from-sidecar"}\n'
      await writeFile(hostMeta, updatedHostMeta)
      readdirSpy.mockClear()
      const afterHostEdit = await runHost(true)
      expect(readdirSpy).not.toHaveBeenCalled()
      expect(afterHostEdit.files[0]?.sidecar).toMatchObject({
        path: hostMeta,
        sizeBytes: Buffer.byteLength(updatedHostMeta)
      })

      // Legacy Grok summaries honor active Orca journal stat-reuse bypass on cached layouts.
      const isolatedRoot = join(root, 'isolated')
      const roots = isolatedScanRoots(isolatedRoot)
      const activeLegacyId = 'grok-legacy-active-1'
      const quietLegacyId = 'grok-legacy-quiet-2'
      const activeSummary = join(roots.grokSessionsDir, 'group-a', activeLegacyId, 'summary.json')
      const quietSummary = join(roots.grokSessionsDir, 'group-a', quietLegacyId, 'summary.json')
      const committed = new Map<string, SessionCommittedStat>()
      for (const filePath of [activeSummary, quietSummary]) {
        await mkdir(dirname(filePath), { recursive: true })
        await writeFile(filePath, '{"info":{"id":"legacy"}}\n')
        await utimes(filePath, quietDate, quietDate)
        await recordCommittedStat(committed, filePath)
        await utimes(dirname(filePath), quietDate, quietDate)
      }
      await utimes(join(roots.grokSessionsDir, 'group-a'), quietDate, quietDate)
      await utimes(roots.grokSessionsDir, quietDate, quietDate)

      seedJournalDb(roots.orcaJournalDbPath, [
        {
          record: makeRecord({
            sessionId: 'chat-grok',
            provider: 'grok',
            workspaceId: 'ws-1',
            createdAt: QUIET_FILE_MS,
            handle: { transport: 'acp', agent: 'grok', nativeId: activeLegacyId }
          }),
          lastActivityAt: QUIET_FILE_MS,
          lastSequence: 1,
          messages: [{ itemId: 'm1', ordinal: 1, role: 'user', text: 'quiet' }]
        }
      ])

      const journalCache = new SessionDiscoveryStatCache((path) => committed.get(path))
      const runSourcePass = async (reuse: boolean) => {
        journalCache.beginPass(QUIET_CUTOFF_MS, reuse)
        const discoveries = await discoverAiVaultSessionSources({
          options: {
            ...roots,
            antigravityAppHome: isolatedRoot,
            includeAntigravityIdeSessions: false,
            statCache: journalCache
          },
          limitPerAgent: 20,
          issues: []
        })
        journalCache.endPass()
        return new Map(discoveries.flatMap((d) => d.files.map((f) => [f.path, f])))
      }
      await runSourcePass(false)

      const extraSummary = ' '
      const expectedBytes =
        Buffer.byteLength('{"info":{"id":"legacy"}}\n') + Buffer.byteLength(extraSummary)
      await appendFile(activeSummary, extraSummary)

      const statSpy = vi.spyOn(wslFs, 'wslGatedStat')
      const isGrokRoot = (p: string) => p.startsWith(roots.grokSessionsDir)
      const grokSummaryStats = () =>
        statSpy.mock.calls
          .filter(([p]) => isGrokRoot(p) && p.endsWith('summary.json'))
          .map(([p]) => p)
      const grokReaddirs = () => readdirSpy.mock.calls.filter(([p]) => isGrokRoot(p))

      statSpy.mockClear()
      readdirSpy.mockClear()
      await runSourcePass(true)
      expect(grokReaddirs()).toHaveLength(0)
      expect(grokSummaryStats()).toEqual([])

      const activeAt = QUIET_CUTOFF_MS + 1_000
      const db = new Database(roots.orcaJournalDbPath)
      try {
        db.prepare('UPDATE journal_chat_state SET last_activity_at = ?').run(activeAt)
      } finally {
        db.close()
      }
      statSpy.mockClear()
      readdirSpy.mockClear()
      const afterActive = await runSourcePass(true)
      expect(grokReaddirs()).toHaveLength(0)
      expect(grokSummaryStats()).toEqual([activeSummary])
      expect(afterActive.get(activeSummary)?.sizeBytes).toBe(expectedBytes)
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })
})
