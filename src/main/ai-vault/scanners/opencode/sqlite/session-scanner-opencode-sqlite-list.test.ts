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
    db.exec('CREATE TABLE kv (key TEXT PRIMARY KEY, value TEXT)')
    db.prepare("INSERT INTO kv (key, value) VALUES ('migration.v1-v2', ?)").run(
      JSON.stringify({ phase: 'completed' })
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

test('opencode list hides legacy v1 rows once kv migration.v1-v2 is completed', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'oc-v1-migrated-'))
  try {
    const dbPath = join(dir, 'opencode.db')
    writeOpenCodeSqliteDatabase(dbPath, [
      { id: 'ses_legacy', turns: [{ role: 'user', parts: ['a'] }] }
    ])

    expect(
      await listOpenCodeSqliteSessions({ dbPaths: [dbPath], limit: 10, issues: [] })
    ).toHaveLength(1)

    const db = new SyncDatabase(dbPath)
    db.exec('CREATE TABLE kv (key TEXT PRIMARY KEY, value TEXT)')
    db.prepare("INSERT INTO kv (key, value) VALUES ('migration.v1-v2', ?)").run('not-json')
    db.close()

    // Malformed kv rows must not break listing or hide unmigrated rows.
    expect(
      await listOpenCodeSqliteSessions({ dbPaths: [dbPath], limit: 10, issues: [] })
    ).toHaveLength(1)

    const db2 = new SyncDatabase(dbPath)
    db2
      .prepare("UPDATE kv SET value = ? WHERE key = 'migration.v1-v2'")
      .run(JSON.stringify({ phase: 'completed' }))
    db2.close()

    // OpenCode 2.x reads session_v2; legacy v1 rows stay hidden even after v2 deletes.
    expect(
      await listOpenCodeSqliteSessions({ dbPaths: [dbPath], limit: 10, issues: [] })
    ).toHaveLength(0)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
