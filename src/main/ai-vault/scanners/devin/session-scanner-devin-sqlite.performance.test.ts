// #57779: full Devin sweeps summed every chat_message body and ran past the 30 s list timeout on
// multi-GB stores. The per-session activity fingerprint must come from a covering index alone.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import SyncDatabase from '../../../sqlite/sync-database'
import { listDevinSqliteSessions } from './session-scanner-devin-sqlite'
import { openDevinSessionsFixture } from './session-scanner-devin-sqlite.test-fixture'

it('fingerprints session activity from a covering index without reading message bodies', async () => {
  const root = mkdtempSync(join(tmpdir(), 'orca-devin-activity-plan-'))
  const dbPath = join(root, 'sessions.db')
  const writer = openDevinSessionsFixture(dbPath)
  const prepare = vi.spyOn(SyncDatabase.prototype, 'prepare')
  try {
    writer.exec(`INSERT INTO sessions
      (id, working_directory, backend_type, model, agent_mode, created_at, last_activity_at, main_chain_id)
      VALUES ('s', '/project', 'cloud', 'devin', 'smart', 1767225600, 1767225660, 0);
      INSERT INTO message_nodes (session_id, node_id, parent_node_id, chat_message, created_at)
      VALUES ('s', 0, NULL, '{"role":"user","content":"Hi"}', 1767225620);`)
    await listDevinSqliteSessions({ dbPaths: [dbPath], limit: Infinity, issues: [] })
    // Explain the SQL the scanner actually ran, so a change to its query is caught here.
    const activitySql = prepare.mock.calls
      .map(([sql]) => sql)
      .filter((sql) => /\bFROM message_nodes\b[\s\S]*\bGROUP BY session_id\b/.test(sql))
    expect(activitySql).toHaveLength(1)
    const plan = writer
      .prepare(`EXPLAIN QUERY PLAN ${activitySql[0]}`)
      .all('s')
      .map((row) => String(row.detail))
    expect(plan.join('\n')).toMatch(/\bSEARCH message_nodes USING COVERING INDEX\b/)
  } finally {
    prepare.mockRestore()
    writer.close()
    rmSync(root, { recursive: true, force: true })
  }
})
