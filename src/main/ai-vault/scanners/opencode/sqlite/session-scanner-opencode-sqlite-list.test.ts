import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import { splitOpenCodeSqliteCandidate } from '../../../../../shared/agent-session/lifecycle/provider-handles/opencode-sqlite-session-path'
import {
  copyOpenCodeSessionsToV2,
  writeOpenCodeSqliteDatabase
} from './session-scanner-opencode-sqlite-fixture'
import { listOpenCodeSqliteSessions } from './session-scanner-opencode-sqlite-list'

// No zcode2 scanner exists to take session_v2 rows, so a ZCode store keeps listing them (#52576).
test('zcode list keeps sessions copied into session_v2', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'oc-v1v2-'))
  try {
    const dbPath = join(dir, 'db.sqlite')
    writeOpenCodeSqliteDatabase(dbPath, [
      { id: 'ses_kept', turns: [{ role: 'user', parts: ['hi'] }] },
      { id: 'ses_migrated', turns: [{ role: 'user', parts: ['hi'] }] }
    ])
    copyOpenCodeSessionsToV2(dbPath, ['ses_migrated'])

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
