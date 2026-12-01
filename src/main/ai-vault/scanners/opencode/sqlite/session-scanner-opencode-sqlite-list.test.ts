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
