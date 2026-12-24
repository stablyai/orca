import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import SyncDatabase from '../../../../sqlite/sync-database'
import { splitOpenCodeSqliteCandidate } from '../../../../../shared/agent-session/lifecycle/provider-handles/opencode-sqlite-session-path'
import {
  copyOpenCodeSessionsToV2,
  writeOpenCodeSqliteDatabase
} from './session-scanner-opencode-sqlite-fixture'
import { listOpenCodeSqliteSessions } from './session-scanner-opencode-sqlite-list'
import { parseOpenCodeSqliteSession } from './session-scanner-opencode-sqlite'
import { parseOpenCode2SqliteSession } from '../../opencode2/session-scanner-opencode2-sqlite'
import { SessionParseCacheDatabase } from '../../../parse-cache/session-parse-cache-database'
import type { PersistedSessionParseCacheEntry } from '../../../parse-cache/session-parse-cache-store'

// No zcode2 scanner exists to take session_v2 rows, so a ZCode store keeps listing them (#52576).
test('zcode list keeps sessions copied into session_v2 and ignores opencode migration kv', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'oc-v1v2-'))
  try {
    const dbPath = join(dir, 'db.sqlite')
    writeOpenCodeSqliteDatabase(dbPath, [
      { id: 'ses_kept', turns: [{ role: 'user', parts: ['hi'] }] },
      { id: 'ses_migrated', turns: [{ role: 'user', parts: ['hi'] }] }
    ])
    copyOpenCodeSessionsToV2(dbPath, ['ses_migrated'])
    const db = new SyncDatabase(dbPath)
    db.exec(
      'CREATE TABLE kv (key TEXT PRIMARY KEY, value TEXT, time_created INTEGER, time_updated INTEGER)'
    )
    db.prepare("INSERT INTO kv VALUES ('migration.v1-v2', ?, ?, ?)").run(
      JSON.stringify({ phase: 'completed' }),
      Number.MAX_SAFE_INTEGER,
      Number.MAX_SAFE_INTEGER
    )
    db.close()

    const candidates = await listOpenCodeSqliteSessions({
      dbPaths: [dbPath],
      limit: 100,
      issues: [],
      agent: 'zcode'
    })
    const ids = candidates.map(
      (candidate) => splitOpenCodeSqliteCandidate(candidate.file.path, 'zcode')?.sessionId
    )
    expect(ids.sort()).toEqual(['ses_kept', 'ses_migrated'])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

// A deleted v2 row must not resurrect from its imported v1 copy, but sessions OpenCode 1.x writes
// after the import live only in the v1 table and must stay listed.
test('opencode list hides only the v1 rows that predate a completed v2 import', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'oc-v1-migrated-'))
  const listedIds = async (): Promise<string[]> =>
    (await listOpenCodeSqliteSessions({ dbPaths: [dbPath], limit: 10, issues: [] })).map(
      (candidate) => splitOpenCodeSqliteCandidate(candidate.file.path)?.sessionId ?? ''
    )
  const dbPath = join(dir, 'opencode.db')
  try {
    writeOpenCodeSqliteDatabase(dbPath, [
      { id: 'ses_imported', turns: [{ role: 'user', parts: ['a'] }] },
      { id: 'ses_after_import', turns: [{ role: 'user', parts: ['b'] }] }
    ])
    const db = new SyncDatabase(dbPath)
    db.exec("UPDATE session SET time_created = 1000, time_updated = 1000 WHERE id = 'ses_imported'")
    db.exec(
      "UPDATE session SET time_created = 3000, time_updated = 3000 WHERE id = 'ses_after_import'"
    )
    db.exec(
      'CREATE TABLE kv (key TEXT PRIMARY KEY, value TEXT, time_created INTEGER, time_updated INTEGER)'
    )
    db.exec("INSERT INTO kv VALUES ('migration.v1-v2', 'not-json', 2000, 2000)")
    db.close()

    expect(await listedIds()).toEqual(['ses_after_import', 'ses_imported'])

    const db2 = new SyncDatabase(dbPath)
    db2
      .prepare("UPDATE kv SET value = ? WHERE key = 'migration.v1-v2'")
      .run(JSON.stringify({ phase: 'completed' }))
    db2.close()

    expect(await listedIds()).toEqual(['ses_after_import'])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

// The session list must show the same total as Stats & Usage, which counts both cache buckets.
const TOKENS = {
  tokens_input: 100,
  tokens_output: 50,
  tokens_reasoning: 7,
  tokens_cache_read: 10_000,
  tokens_cache_write: 2_000
}
const NO_CACHE = { ...TOKENS, tokens_cache_read: 0, tokens_cache_write: 0 }

test.each([
  { name: 'cache read and write', tokens: TOKENS, alter: [], expected: 12_157 },
  { name: 'no cache tokens', tokens: NO_CACHE, alter: [], expected: 157 },
  {
    name: 'NULL cache columns',
    tokens: NO_CACHE,
    alter: [
      'ALTER TABLE session DROP COLUMN tokens_cache_read',
      'ALTER TABLE session DROP COLUMN tokens_cache_write',
      'ALTER TABLE session ADD COLUMN tokens_cache_read INTEGER',
      'ALTER TABLE session ADD COLUMN tokens_cache_write INTEGER'
    ],
    expected: 157
  },
  {
    name: 'a schema without cache columns',
    tokens: NO_CACHE,
    alter: [
      'ALTER TABLE session DROP COLUMN tokens_cache_read',
      'ALTER TABLE session DROP COLUMN tokens_cache_write'
    ],
    expected: 157
  },
  {
    name: 'a schema that has cache read but no cache write',
    tokens: TOKENS,
    alter: ['ALTER TABLE session DROP COLUMN tokens_cache_write'],
    expected: 10_157
  }
])('opencode session total counts cache tokens: $name', async ({ tokens, alter, expected }) => {
  const dir = mkdtempSync(join(tmpdir(), 'oc-tokens-'))
  try {
    const dbPath = join(dir, 'opencode.db')
    writeOpenCodeSqliteDatabase(dbPath, [
      { id: 'ses_1', tokens, turns: [{ role: 'user', parts: ['hi'] }] }
    ])
    const db = new SyncDatabase(dbPath)
    for (const statement of alter) {
      db.exec(statement)
    }
    db.close()

    const session = await parseOpenCodeSqliteSession({
      dbPath,
      sessionId: 'ses_1',
      platform: 'linux'
    })
    expect(session?.totalTokens).toBe(expected)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('opencode 2 session total counts cache tokens', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'oc2-tokens-'))
  try {
    const dbPath = join(dir, 'opencode.db')
    writeOpenCodeSqliteDatabase(dbPath, [
      { id: 'ses_1', turns: [{ role: 'user', parts: ['hi'] }] },
      { id: 'ses_2', turns: [{ role: 'user', parts: ['hi'] }] }
    ])
    copyOpenCodeSessionsToV2(dbPath, ['ses_1', 'ses_2'])
    const db = new SyncDatabase(dbPath)
    db.exec(
      `UPDATE session_v2 SET tokens_input = 100, tokens_output = 50, tokens_reasoning = 7,
         tokens_cache_read = 10000, tokens_cache_write = 2000 WHERE id = 'ses_1'`
    )
    db.exec(
      `UPDATE session_v2 SET tokens_input = 100, tokens_output = 50, tokens_reasoning = 7
         WHERE id = 'ses_2'`
    )
    db.close()

    const totals = await Promise.all(
      ['ses_1', 'ses_2'].map(
        async (sessionId) =>
          (
            await parseOpenCode2SqliteSession({
              dbPath,
              sessionId,
              platform: 'linux'
            })
          )?.totalTokens
      )
    )
    expect(totals).toEqual([12_157, 157])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('parse cache drops rows cached with the old OpenCode totals once on upgrade', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'oc-tokens-cache-'))
  try {
    const dbPath = join(dir, 'opencode.db')
    writeOpenCodeSqliteDatabase(dbPath, [{ id: 'ses_1', turns: [{ role: 'user', parts: ['hi'] }] }])
    copyOpenCodeSessionsToV2(dbPath, ['ses_1'])
    const args = { dbPath, sessionId: 'ses_1', platform: 'linux' as const }
    const sessions = await Promise.all([
      parseOpenCodeSqliteSession(args),
      parseOpenCodeSqliteSession({ ...args, agent: 'zcode' }),
      parseOpenCode2SqliteSession(args)
    ])
    const rows = sessions.map((session, index): [string, PersistedSessionParseCacheEntry] => [
      `${dbPath}#${index}`,
      { mtimeMs: 1, sizeBytes: null, platform: 'linux', session }
    ])
    const otherAgent = { ...sessions[0]!, agent: 'claude' as const }
    rows.push([
      'other.jsonl',
      { mtimeMs: 1, sizeBytes: null, platform: 'linux', session: otherAgent }
    ])
    expect(sessions.map((session) => session?.agent)).toEqual(['opencode', 'zcode', 'opencode2'])

    const cachePath = join(dir, 'parse-cache.sqlite')
    const cache = new SessionParseCacheDatabase(cachePath)
    cache.write(rows, 1)
    cache.close()
    const raw = new SyncDatabase(cachePath)
    raw.exec("DELETE FROM meta WHERE key = 'opencode_cache_tokens_rows_version'")
    raw.close()
    const repaired = new SessionParseCacheDatabase(cachePath)
    repaired.write(rows.slice(0, 1), 2)
    repaired.close()
    new SessionParseCacheDatabase(cachePath).close()

    const check = new SyncDatabase(cachePath)
    expect(check.prepare('SELECT path FROM rows ORDER BY path').all()).toEqual([
      { path: `${dbPath}#0` },
      { path: 'other.jsonl' }
    ])
    check.close()
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
