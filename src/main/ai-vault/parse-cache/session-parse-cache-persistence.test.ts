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
  createSessionParseStats,
  parseAgentSessionFileCached,
  type SessionParseStats
} from './session-scanner-parse-cache'
import { resetSessionParseCacheForTests } from './session-parse-cache-store'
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
})
