import { mkdtemp, readdir, rm, stat, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import SyncDatabase from '../../sqlite/sync-database'
import {
  flushSessionParseCachePersist,
  initSessionParseCachePersistence,
  resetSessionParseCachePersistenceForTests
} from './session-parse-cache-persistence'
import { SESSION_PARSE_CACHE_SCHEMA_VERSION } from './session-parse-cache-database'
import {
  parseAgentSessionFileCached,
  parseAgentSessionFileCachedWithKey,
  createSessionParseStats,
  type SessionParseStats
} from './session-scanner-parse-cache'
import {
  getSessionParseCacheEntry,
  invalidateSessionParseCacheEntry,
  MAX_UNLISTED_ENTRIES,
  noteSessionParseCacheListed,
  resetSessionParseCacheForTests,
  setSessionParseCacheColdTier,
  storeSessionParseCacheEntry,
  trimSessionParseCacheForIdle,
  type SessionParseCacheEntry
} from './session-parse-cache-store'
import type { FileWithMtime, SessionFileCandidate } from '../session-scanner-types'

const APP_VERSION = '1.2.3-test'

let tempRoots: string[] = []

beforeEach(() => {
  resetSessionParseCacheForTests()
  resetSessionParseCachePersistenceForTests()
})

afterEach(async () => {
  resetSessionParseCachePersistenceForTests()
  await Promise.all(tempRoots.map((root) => rm(root, { recursive: true, force: true })))
  tempRoots = []
})

async function makeTempDir(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'orca-parse-cache-persist-'))
  tempRoots.push(root)
  return root
}

async function claudeCandidate(path: string): Promise<SessionFileCandidate> {
  const fileStat = await stat(path)
  const file: FileWithMtime = {
    path,
    mtimeMs: fileStat.mtimeMs,
    modifiedAt: fileStat.mtime.toISOString(),
    sizeBytes: fileStat.size
  }
  return { agent: 'claude', file, codexHome: null }
}

function userRecord(index: number, text: string): string {
  return JSON.stringify({
    type: 'user',
    sessionId: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
    timestamp: new Date(1740000000000 + index * 60_000).toISOString(),
    cwd: '/repo/app',
    gitBranch: 'main',
    message: { role: 'user', content: text }
  })
}

function assistantRecord(index: number, text: string): string {
  return JSON.stringify({
    type: 'assistant',
    sessionId: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
    timestamp: new Date(1740000000000 + index * 60_000).toISOString(),
    message: {
      role: 'assistant',
      model: 'claude-fable-5',
      content: [{ type: 'text', text }],
      usage: { input_tokens: 100, output_tokens: 40 }
    }
  })
}

async function writeTranscript(
  root: string,
  name = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee'
): Promise<string> {
  const path = join(root, `${name}.jsonl`)
  await writeFile(path, `${userRecord(0, 'first question')}\n${assistantRecord(1, 'answer')}\n`)
  return path
}

async function parse(path: string): Promise<SessionParseStats> {
  const stats = createSessionParseStats()
  await parseAgentSessionFileCached(await claudeCandidate(path), process.platform, stats)
  return stats
}

function simulateRestart(cacheFile: string): void {
  resetSessionParseCacheForTests()
  resetSessionParseCachePersistenceForTests()
  initSessionParseCachePersistence({ filePath: cacheFile, appVersion: APP_VERSION })
}

describe('session parse cache persistence', () => {
  it('keeps its rows while builds on other schema versions share the folder, and prunes all but one of theirs not in use', async () => {
    const root = await makeTempDir()
    const cacheFile = join(root, 'session-parse-cache.json')
    initSessionParseCachePersistence({ filePath: cacheFile, appVersion: APP_VERSION })
    const transcript = await writeTranscript(root)
    await parse(transcript)
    await flushSessionParseCachePersist()
    resetSessionParseCachePersistenceForTests()
    // A pre-versioning build replaces its file with its own schema on start; two older ones were used before it.
    const otherBuild = (name: string, version: number, usedAt: number) => {
      const db = new SyncDatabase(join(root, name))
      db.exec('CREATE TABLE meta(key TEXT PRIMARY KEY, value TEXT NOT NULL)')
      db.prepare("INSERT INTO meta VALUES ('schema_version', ?)").run(String(version))
      db.close()
      return utimes(join(root, name), usedAt, usedAt)
    }
    await rm(join(root, 'session-parse-cache.sqlite'), { force: true })
    await otherBuild('session-parse-cache.sqlite', 8, 3_000)
    await otherBuild('session-parse-cache.v7.sqlite', 7, 2_000)
    await otherBuild('session-parse-cache.v6.sqlite', 6, 1_000)
    await otherBuild('session-parse-cache.v5.sqlite', 5, 500)
    const running = new SyncDatabase(join(root, 'session-parse-cache.v5.sqlite'))
    running.pragma('journal_mode = WAL')
    running.prepare('SELECT * FROM meta').all()
    // Still open, yet the least recently written: only the open check keeps it.
    for (const suffix of ['', '-wal']) {
      await utimes(join(root, `session-parse-cache.v5.sqlite${suffix}`), 500, 500)
    }

    try {
      simulateRestart(cacheFile)
      expect(await parse(transcript)).toMatchObject({ reused: 1, fullParses: 0 })
      expect((await readdir(root)).filter((name) => name.endsWith('.sqlite')).sort()).toEqual(
        [
          'session-parse-cache.sqlite',
          'session-parse-cache.v5.sqlite',
          `session-parse-cache.v${SESSION_PARSE_CACHE_SCHEMA_VERSION}.sqlite`
        ].sort()
      )
    } finally {
      running.close()
    }
  })

  it('invalidating_listed_parse_cache_entry_removes_it_from_listed_paths', () => {
    const makeEntry = (mtimeMs: number): SessionParseCacheEntry => ({
      mtimeMs,
      sizeBytes: 128,
      platform: process.platform,
      session: null,
      resume: null
    })
    const targetPath = '/tmp/orca-listed-invalidated.jsonl'
    const pinnedPath = '/tmp/orca-listed-pinned.jsonl'

    noteSessionParseCacheListed(targetPath)
    storeSessionParseCacheEntry(targetPath, makeEntry(1))
    noteSessionParseCacheListed(pinnedPath)
    storeSessionParseCacheEntry(pinnedPath, makeEntry(1))

    invalidateSessionParseCacheEntry(targetPath)
    storeSessionParseCacheEntry(targetPath, makeEntry(1))
    storeSessionParseCacheEntry(pinnedPath, makeEntry(1))

    for (let i = 0; i < MAX_UNLISTED_ENTRIES; i++) {
      storeSessionParseCacheEntry(`/tmp/orca-unlisted-${i}.jsonl`, makeEntry(2 + i))
    }

    expect(getSessionParseCacheEntry(targetPath)).toBeUndefined()
    expect(getSessionParseCacheEntry(pinnedPath)).toBeDefined()

    setSessionParseCacheColdTier({ read: () => undefined, stored: () => {}, deleted: () => {} })
    const idleTarget = '/tmp/orca-listed-invalidated-idle.jsonl'
    const idlePinned = '/tmp/orca-listed-pinned-idle.jsonl'
    noteSessionParseCacheListed(idleTarget)
    storeSessionParseCacheEntry(idleTarget, makeEntry(1))
    noteSessionParseCacheListed(idlePinned)
    storeSessionParseCacheEntry(idlePinned, makeEntry(1))

    invalidateSessionParseCacheEntry(idleTarget)
    storeSessionParseCacheEntry(idleTarget, makeEntry(1))
    storeSessionParseCacheEntry(idlePinned, makeEntry(1))
    trimSessionParseCacheForIdle()

    expect(getSessionParseCacheEntry(idleTarget)).toBeUndefined()
    expect(getSessionParseCacheEntry(idlePinned)).toBeDefined()
  })

  it('unpins shared-agent parse cache key when base transcript path is invalidated', () => {
    const makeEntry = (mtimeMs: number): SessionParseCacheEntry => ({
      mtimeMs,
      sizeBytes: 128,
      platform: process.platform,
      session: null,
      resume: null
    })
    setSessionParseCacheColdTier({ read: () => undefined, stored: () => {}, deleted: () => {} })
    const sharedPath = '/tmp/orca-shared-transcript.jsonl'
    const sharedKey = `${sharedPath}#pi`
    const sharedPinnedKey = '/tmp/orca-shared-pinned.jsonl#pi'

    noteSessionParseCacheListed(sharedKey)
    storeSessionParseCacheEntry(sharedKey, makeEntry(1))
    noteSessionParseCacheListed(sharedPinnedKey)
    storeSessionParseCacheEntry(sharedPinnedKey, makeEntry(1))

    invalidateSessionParseCacheEntry(sharedPath)
    storeSessionParseCacheEntry(sharedKey, makeEntry(1))
    storeSessionParseCacheEntry(sharedPinnedKey, makeEntry(1))

    for (let i = 0; i < 70; i++) {
      storeSessionParseCacheEntry(`/tmp/orca-shared-filler-${i}.jsonl`, makeEntry(2 + i))
    }
    trimSessionParseCacheForIdle()

    expect(getSessionParseCacheEntry(sharedKey)).toBeUndefined()
    expect(getSessionParseCacheEntry(sharedPinnedKey)).toBeDefined()
  })

  it('keeps listed parse cache entry pinned after forced whole read on listed scan', async () => {
    const root = await makeTempDir()
    const transcript = await writeTranscript(root)
    const candidate = await claudeCandidate(transcript)
    setSessionParseCacheColdTier({ read: () => undefined, stored: () => {}, deleted: () => {} })

    const { key } = await parseAgentSessionFileCachedWithKey(
      candidate,
      process.platform,
      createSessionParseStats(),
      'whole',
      undefined,
      false,
      true
    )
    const makeNewer = (mtimeMs: number): SessionParseCacheEntry => ({
      mtimeMs,
      sizeBytes: 128,
      platform: process.platform,
      session: null,
      resume: null
    })
    for (let i = 0; i < 70; i++) {
      storeSessionParseCacheEntry(
        `/tmp/orca-idle-filler-${i}.jsonl`,
        makeNewer(candidate.file.mtimeMs + 1 + i)
      )
    }

    trimSessionParseCacheForIdle()
    expect(getSessionParseCacheEntry(key)).toBeDefined()
  })

  it('keeps listed parse cache entry pinned after forced any read on covered listed scan', async () => {
    const root = await makeTempDir()
    const transcript = await writeTranscript(root)
    const candidate = await claudeCandidate(transcript)
    setSessionParseCacheColdTier({ read: () => undefined, stored: () => {}, deleted: () => {} })

    await parseAgentSessionFileCachedWithKey(
      candidate,
      process.platform,
      createSessionParseStats(),
      undefined,
      undefined,
      false,
      true
    )
    const { key } = await parseAgentSessionFileCachedWithKey(
      candidate,
      process.platform,
      createSessionParseStats(),
      'any',
      undefined,
      false,
      true
    )
    const makeNewer = (mtimeMs: number): SessionParseCacheEntry => ({
      mtimeMs,
      sizeBytes: 128,
      platform: process.platform,
      session: null,
      resume: null
    })
    for (let i = 0; i < 70; i++) {
      storeSessionParseCacheEntry(
        `/tmp/orca-idle-any-filler-${i}.jsonl`,
        makeNewer(candidate.file.mtimeMs + 1 + i)
      )
    }

    trimSessionParseCacheForIdle()
    expect(getSessionParseCacheEntry(key)).toBeDefined()
  })
})
