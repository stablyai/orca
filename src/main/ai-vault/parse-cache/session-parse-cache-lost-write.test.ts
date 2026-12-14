import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import {
  flushSessionParseCachePersist,
  initSessionParseCachePersistence,
  resetSessionParseCachePersistenceForTests,
  sessionParseCacheLostWrites,
  withSessionParseCacheDatabase
} from './session-parse-cache-persistence'
import {
  peekSessionParseCacheEntry,
  resetSessionParseCacheForTests,
  storeSessionParseCacheEntry
} from './session-parse-cache-store'
import { historySession } from '../structured-sessions/structured-session-ownership.test-support'

let root = ''

afterEach(async () => {
  resetSessionParseCachePersistenceForTests()
  resetSessionParseCacheForTests()
  await rm(root, { recursive: true, force: true })
})

// No tier may claim a row the database lacks: a later reload would miss it or return an older version.
it('drops a row from memory when its cache write fails', async () => {
  root = await mkdtemp(join(tmpdir(), 'orca-parse-cache-lost-write-'))
  initSessionParseCachePersistence({
    filePath: join(root, 'cache', 'cache.json'),
    appVersion: 'test'
  })
  withSessionParseCacheDatabase((db) => db.pragma('query_only = ON'), undefined)
  const lostBefore = sessionParseCacheLostWrites()
  const path = join(root, 'rollout.jsonl')
  storeSessionParseCacheEntry(path, {
    mtimeMs: 1,
    sizeBytes: 1,
    platform: process.platform,
    session: historySession({ filePath: path }),
    resume: null
  })
  await flushSessionParseCachePersist()
  expect(sessionParseCacheLostWrites()).toBe(lostBefore + 1)
  expect(peekSessionParseCacheEntry(path)).toBeUndefined()
})
