// Perf contract for #104243 (sidecar directory layout cache + LRU eviction priority):
// Warm reuse passes for sidecar agents skip readdir and share verified listings with retirement,
// legacy Grok summaries also skip quiet file stats, and over-budget eviction drops layout-only
// sidecar directories before non-sidecar directories holding reusable file stats.

import { appendFile, mkdir, mkdtemp, rm, stat, utimes, writeFile } from 'node:fs/promises'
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

describe('session discovery sidecar directory layout cache', () => {
  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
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

  it('detects async sidecar edits without re-listing cached directories', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: PASS_NOW_MS })
    const root = await mkdtemp(join(tmpdir(), 'orca-cursor-sidecar-freshness-'))
    const quietDate = new Date(QUIET_FILE_MS)
    const readdirSpy = vi.spyOn(wslFs, 'wslGatedReaddir')
    try {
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
      const beforeEdit = await runCursor(false)
      expect(beforeEdit.files[0]?.sidecar).toMatchObject({
        path: cursorMeta,
        sizeBytes: Buffer.byteLength('{"title":"before"}\n')
      })

      const updatedMeta = '{"title":"after-sidecar-edit"}\n'
      await writeFile(cursorMeta, updatedMeta)
      readdirSpy.mockClear()
      const afterEdit = await runCursor(true)
      expect(readdirSpy).not.toHaveBeenCalled()
      expect(afterEdit.files[0]?.sidecar).toMatchObject({
        path: cursorMeta,
        sizeBytes: Buffer.byteLength(updatedMeta)
      })
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('detects Grok agent-host meta.json edits without re-listing cached directories', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: PASS_NOW_MS })
    const root = await mkdtemp(join(tmpdir(), 'orca-grok-host-sidecar-freshness-'))
    const quietDate = new Date(QUIET_FILE_MS)
    const readdirSpy = vi.spyOn(wslFs, 'wslGatedReaddir')
    try {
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
      const beforeEdit = await runHost(false)
      expect(beforeEdit.files[0]?.sidecar).toMatchObject({
        path: hostMeta,
        sizeBytes: Buffer.byteLength('{"title":"v1"}\n')
      })

      const updatedMeta = '{"title":"v2-from-sidecar"}\n'
      await writeFile(hostMeta, updatedMeta)
      readdirSpy.mockClear()
      const afterEdit = await runHost(true)
      expect(readdirSpy).not.toHaveBeenCalled()
      expect(afterEdit.files[0]?.sidecar).toMatchObject({
        path: hostMeta,
        sizeBytes: Buffer.byteLength(updatedMeta)
      })
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('bypasses quiet legacy Grok summary stat reuse on active Orca journal rows', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: PASS_NOW_MS })
    const root = await mkdtemp(join(tmpdir(), 'orca-grok-journal-bypass-'))
    const quietDate = new Date(QUIET_FILE_MS)
    const readdirSpy = vi.spyOn(wslFs, 'wslGatedReaddir')
    try {
      const roots = isolatedScanRoots(root)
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
            antigravityAppHome: root,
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

  it('evicts layout-only sidecar dirs before reusable dirs when over LRU budget', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: PASS_NOW_MS })
    const root = await mkdtemp(join(tmpdir(), 'orca-sidecar-lru-priority-'))
    const quietDate = new Date(QUIET_FILE_MS)
    try {
      // Directory cap: newer layout-only Cursor dirs evict before older reusable Claude buckets.
      const claudeRoot = join(root, 'claude')
      const claudeBucket = join(claudeRoot, '-Users-dev-proj')
      const claudeFile = join(claudeBucket, 'sess.jsonl')
      const cursorRoot = join(root, 'cursor')
      const cursorProj = join(cursorRoot, 'proj-1')
      const cursorTranscripts = join(cursorProj, 'agent-transcripts')
      const cursorChat = join(cursorTranscripts, 'chat-1')
      const cursorFile = join(cursorChat, 'chat-1.jsonl')
      const cursorMeta = join(root, 'meta', 'chat-1.meta.json')
      await mkdir(claudeBucket, { recursive: true })
      await mkdir(cursorChat, { recursive: true })
      await mkdir(dirname(cursorMeta), { recursive: true })
      await writeFile(claudeFile, '{"type":"user"}\n')
      await writeFile(cursorFile, '{"type":"user"}\n')
      await writeFile(cursorMeta, '{"title":"meta"}\n')
      for (const target of [
        claudeFile,
        cursorFile,
        cursorMeta,
        claudeBucket,
        claudeRoot,
        cursorChat,
        cursorTranscripts,
        cursorProj,
        cursorRoot
      ]) {
        await utimes(target, quietDate, quietDate)
      }

      const committed = new Map<string, SessionCommittedStat>()
      await recordCommittedStat(committed, claudeFile)
      const dirCapCache = new SessionDiscoveryStatCache((path) => committed.get(path), {
        maxDirectories: 4
      })
      const runClaude = () =>
        discoverFiles({
          rootDir: claudeRoot,
          limit: 10,
          agent: 'claude',
          issues: [],
          extensions: ['.jsonl'],
          directoryPredicate: isClaudeProjectBucketDirectory,
          statCache: dirCapCache
        })

      dirCapCache.beginPass(QUIET_CUTOFF_MS, false)
      await runClaude()
      await discoverFiles({
        rootDir: cursorRoot,
        limit: 10,
        agent: 'cursor',
        issues: [],
        extensions: ['.jsonl'],
        contentDependencyPath: () => Promise.resolve(cursorMeta),
        statCache: dirCapCache
      })
      dirCapCache.endPass()

      dirCapCache.beginPass(QUIET_CUTOFF_MS, true)
      expect(dirCapCache.canProbeDirectoryLayout(claudeRoot)).toBe(true)
      expect(dirCapCache.canProbeDirectoryLayout(claudeBucket)).toBe(true)
      expect(dirCapCache.canProbeDirectoryLayout(cursorRoot)).toBe(false)
      expect(dirCapCache.canProbeDirectoryLayout(cursorProj)).toBe(false)

      const io = countIo()
      try {
        const before = io.read()
        const reusedClaude = await runClaude()
        // 1 stat(claudeRoot) + 1 lstat(claudeBucket); 0 readdirs and 0 file stats.
        expect(io.delta(before)).toEqual({ fs: 2, rpc: 0, sql: 0 })
        expect(reusedClaude.files).toHaveLength(1)
      } finally {
        io.restore()
      }
      dirCapCache.endPass()

      // Entry cap + sticky layoutOnly: Pass 1 evicts layoutOnly, Pass 2 evicts statFlags-less.
      const sharedDir = join(root, 'shared')
      const sharedFile = join(sharedDir, 'shared.jsonl')
      const emptyDir = join(root, 'empty-non-sidecar')
      const sidecarDir = join(root, 'sidecar-only')
      const reusableDirB = join(root, 'reusable-b')
      await mkdir(sharedDir, { recursive: true })
      await mkdir(emptyDir, { recursive: true })
      await mkdir(sidecarDir, { recursive: true })
      await mkdir(reusableDirB, { recursive: true })
      await writeFile(sharedFile, '{"type":"user"}\n')
      await writeFile(join(emptyDir, 'a.txt'), 'a')
      await writeFile(join(emptyDir, 'b.txt'), 'b')
      await writeFile(join(sidecarDir, 's.jsonl'), '{"type":"user"}\n')
      await writeFile(join(sidecarDir, 'note.txt'), 'n')
      await writeFile(join(reusableDirB, 'b.jsonl'), '{"type":"user"}\n')
      for (const target of [
        sharedFile,
        join(emptyDir, 'a.txt'),
        join(emptyDir, 'b.txt'),
        join(sidecarDir, 's.jsonl'),
        join(sidecarDir, 'note.txt'),
        join(reusableDirB, 'b.jsonl'),
        sharedDir,
        emptyDir,
        sidecarDir,
        reusableDirB
      ]) {
        await utimes(target, quietDate, quietDate)
      }

      const entryCapCache = new SessionDiscoveryStatCache(() => undefined, {
        maxDirectories: 10,
        maxTotalEntries: 3
      })
      const walkReusable = (rootDir: string) =>
        discoverFiles({
          rootDir,
          limit: 10,
          agent: 'claude',
          issues: [],
          extensions: ['.jsonl'],
          statCache: entryCapCache
        })
      const walkLayoutOnly = (rootDir: string) =>
        discoverFiles({
          rootDir,
          limit: 10,
          agent: 'cursor',
          issues: [],
          extensions: ['.jsonl'],
          contentDependencyPath: () => Promise.resolve(cursorMeta),
          statCache: entryCapCache
        })

      // Pass 1: sharedDir (1) + emptyDir (2) + sidecarDir (2) = 5 > 3; Pass 1 evicts sidecarDir.
      entryCapCache.beginPass(QUIET_CUTOFF_MS, false)
      await walkReusable(sharedDir)
      await walkLayoutOnly(sharedDir)
      await walkReusable(emptyDir)
      await walkLayoutOnly(sidecarDir)
      entryCapCache.endPass()

      // Pass 2: layout-only hit keeps sharedDir reusable; adding reusableDirB (4 > 3) evicts emptyDir.
      entryCapCache.beginPass(QUIET_CUTOFF_MS, true)
      expect(entryCapCache.canProbeDirectoryLayout(sidecarDir)).toBe(false)
      expect(entryCapCache.canProbeDirectoryLayout(sharedDir)).toBe(true)
      expect(entryCapCache.canProbeDirectoryLayout(emptyDir)).toBe(true)
      await walkLayoutOnly(sharedDir)
      await walkReusable(reusableDirB)
      entryCapCache.endPass()

      entryCapCache.beginPass(QUIET_CUTOFF_MS, true)
      expect(entryCapCache.canProbeDirectoryLayout(emptyDir)).toBe(false)
      expect(entryCapCache.canProbeDirectoryLayout(sharedDir)).toBe(true)
      expect(entryCapCache.canProbeDirectoryLayout(reusableDirB)).toBe(true)
      entryCapCache.endPass()
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })
})
