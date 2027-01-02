// Perf contract for #104057 (foreign SQLite discovery cache in reader worker):
// Warm periodic scans over quiet OpenCode v1/v2, ZCode, Hermes, and Devin SQLite stores (including
// clean-closed WAL databases) must reuse cached results with zero SQLite opens/prepares at N and
// 10N rows, and multi-DB updates must re-read only changed sibling databases.

import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { countIo, expectIoAtScale } from '#shared/testing/operation-count.test-support'
import SyncDatabase from '../../../../sqlite/sync-database'
import { listOpenCodeSqliteSessions } from '../sqlite/session-scanner-opencode-sqlite-list'
import {
  clearOpenCodeSqliteDiscoveryCache,
  listOpenCodeSqliteSessionsCached
} from './session-scanner-opencode-sqlite-discovery-cache'
import {
  listPaths,
  seedDevinStore,
  seedHermesStore,
  seedOpenCodeStore,
  storedIdsViaDispatch
} from './session-scanner-opencode-sqlite.test-fixture'

function openCodeRows(prefix: string, count: number, baseTime: number) {
  return Array.from({ length: count }, (_, i) => ({
    id: `${prefix}-${i}`,
    timeUpdated: baseTime + i
  }))
}

describe.skipIf(process.platform === 'win32')('SQLite discovery cache perf contract', () => {
  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
    clearOpenCodeSqliteDiscoveryCache()
  })

  it('reuses settled caches across all SQLite agents and stored-session-ids with zero SQL prepares at N and 10N rows', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 60_000 })
    const io = countIo()
    io.spy('sql', SyncDatabase.prototype, 'prepare')
    try {
      await expectIoAtScale(
        async (size) => {
          const dir = mkdtempSync(join(tmpdir(), 'orca-opencode-cache-perf-'))
          const openCodeDb = join(dir, 'opencode.db')
          const zcodeDb = join(dir, 'db.sqlite')
          const hermesDb = join(dir, 'state.db')
          const devinDb = join(dir, 'sessions.db')
          seedOpenCodeStore(openCodeDb, {
            v1: openCodeRows('v1', size, 1_000),
            v2: openCodeRows('v2', size, 2_000),
            wal: true
          })
          seedOpenCodeStore(zcodeDb, { v1: openCodeRows('zc', size, 3_000), wal: true })
          seedHermesStore(hermesDb, size)
          seedDevinStore(devinDb, size)
          const probeIds = Array.from({ length: size }).flatMap((_, i) => [`v1-${i}`, `v2-${i}`])
          await listPaths({ dbPaths: [openCodeDb] })
          await listPaths({ dbPaths: [openCodeDb], agent: 'opencode2' })
          await listPaths({ dbPaths: [zcodeDb], agent: 'zcode' })
          await listPaths({ dbPaths: [hermesDb], agent: 'hermes' })
          await listPaths({ dbPaths: [devinDb], agent: 'devin' })
          await storedIdsViaDispatch(openCodeDb, probeIds)
          return { dir, openCodeDb, zcodeDb, hermesDb, devinDb, probeIds }
        },
        async ({ openCodeDb, zcodeDb, hermesDb, devinDb, probeIds }, size) => {
          expect(await listPaths({ dbPaths: [openCodeDb] })).toHaveLength(size)
          expect(await listPaths({ dbPaths: [openCodeDb], agent: 'opencode2' })).toHaveLength(size)
          expect(await listPaths({ dbPaths: [zcodeDb], agent: 'zcode' })).toHaveLength(size)
          expect(await listPaths({ dbPaths: [hermesDb], agent: 'hermes' })).toHaveLength(size)
          expect(await listPaths({ dbPaths: [devinDb], agent: 'devin' })).toHaveLength(size)
          expect(await storedIdsViaDispatch(openCodeDb, probeIds)).toHaveLength(size * 2)
        },
        {
          n: 5,
          ceiling: { fs: 30, rpc: 0, sql: 0 },
          io,
          cleanup: ({ dir }) => {
            clearOpenCodeSqliteDiscoveryCache()
            rmSync(dir, { recursive: true, force: true })
          }
        }
      )
    } finally {
      io.restore()
    }
  })

  it('re-reads only the modified sibling during multi-DB scans as quiet DB rows scale 10x', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 60_000 })
    const io = countIo()
    io.spy('sql', SyncDatabase.prototype, 'prepare')
    try {
      await expectIoAtScale(
        async (size) => {
          const dir = mkdtempSync(join(tmpdir(), 'orca-opencode-multidb-perf-'))
          const dbA = join(dir, 'opencode.db')
          const dbB = join(dir, 'opencode-beta.db')
          seedOpenCodeStore(dbA, { v1: openCodeRows('v1', size, 1_000), wal: true })
          seedOpenCodeStore(dbB, { v1: openCodeRows('v1', 2, 1_000), wal: true })
          await listOpenCodeSqliteSessionsCached({
            agent: 'opencode',
            dbPaths: [dbA, dbB],
            limit: Infinity,
            readDb: (dbPath, issues) =>
              listOpenCodeSqliteSessions({ dbPaths: [dbPath], limit: Infinity, issues })
          })
          const writer = new SyncDatabase(dbB)
          writer.exec(`
            PRAGMA wal_autocheckpoint = 0;
            INSERT INTO session VALUES ('b-new', NULL, '/repo/a', 9999, 9999, NULL);
          `)
          return { dir, dbA, dbB, writer }
        },
        async ({ dbA, dbB }, size) => {
          const openedPaths: string[] = []
          const result = await listOpenCodeSqliteSessionsCached({
            agent: 'opencode',
            dbPaths: [dbA, dbB],
            limit: Infinity,
            readDb: (dbPath, issues) => {
              openedPaths.push(dbPath)
              return listOpenCodeSqliteSessions({ dbPaths: [dbPath], limit: Infinity, issues })
            }
          })
          expect(openedPaths).toEqual([dbB])
          expect(result.candidates).toHaveLength(size + 1)
          expect(result.candidates[0]?.file.path).toBe(`${dbB}#b-new`)
        },
        {
          n: 10,
          ceiling: { fs: 16, rpc: 0, sql: 10 },
          io,
          cleanup: ({ dir, writer }) => {
            writer.close()
            clearOpenCodeSqliteDiscoveryCache()
            rmSync(dir, { recursive: true, force: true })
          }
        }
      )
    } finally {
      io.restore()
    }
  })
})
