import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { AiVaultScanIssue } from '../../../../shared/ai-vault/contracts/ai-vault-types'
import SyncDatabase from '../../../sqlite/sync-database'
import type { SessionFileDiscovery } from '../../session-scanner-types'
import { listOpenCode2SqliteSessions } from '../opencode2/session-scanner-opencode2-sqlite-list'
import {
  includeSharedOpenCode2SessionsOutsideWindow,
  omitOpenCodeSessionsClaimedByOpenCode2
} from './session-scanner-opencode-sources'
import { listOpenCodeSqliteSessions } from './sqlite/session-scanner-opencode-sqlite-list'

const roots: string[] = []

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

describe('OpenCode session ownership', () => {
  it('keeps a shared opencode.db session on OpenCode 2 and leaves v1-only rows on OpenCode', async () => {
    // Both scanners emit opencode.db#id; the search index rewrites that key forever (#52576).
    const root = await mkdtemp(join(tmpdir(), 'orca-opencode-owners-'))
    roots.push(root)
    const dbPath = join(root, 'opencode.db')
    const db = new SyncDatabase(dbPath)
    db.exec(`
      CREATE TABLE session (
        id TEXT PRIMARY KEY,
        parent_id TEXT,
        time_created INTEGER NOT NULL,
        time_updated INTEGER NOT NULL,
        time_archived INTEGER
      );
      CREATE TABLE session_v2 (
        id TEXT PRIMARY KEY,
        parent_id TEXT,
        time_created INTEGER NOT NULL,
        time_updated INTEGER NOT NULL,
        time_archived INTEGER
      );
    `)
    const insertV1 = db.prepare(
      'INSERT INTO session (id, parent_id, time_created, time_updated, time_archived) VALUES (?, NULL, 1, ?, NULL)'
    )
    const insertV2 = db.prepare(
      'INSERT INTO session_v2 (id, parent_id, time_created, time_updated, time_archived) VALUES (?, NULL, 1, ?, ?)'
    )
    insertV1.run('ses_v1', 3_000)
    insertV1.run('ses_archived', 2_000)
    insertV1.run('ses_shared', 1_000)
    insertV2.run('ses_shared', 5_000, null)
    insertV2.run('ses_v2', 4_000, null)
    insertV2.run('ses_archived', 9_000, 1)
    db.close()

    const issues: AiVaultScanIssue[] = []
    const [v1, v2] = await Promise.all([
      listOpenCodeSqliteSessions({ dbPaths: [dbPath], limit: Number.POSITIVE_INFINITY, issues }),
      listOpenCode2SqliteSessions({ dbPaths: [dbPath], limit: Number.POSITIVE_INFINITY, issues })
    ])
    expect(issues).toEqual([])
    expect(v1.map((candidate) => candidate.file.path)).toEqual([
      `${dbPath}#ses_v1`,
      `${dbPath}#ses_archived`,
      `${dbPath}#ses_shared`
    ])
    expect(v2.map((candidate) => candidate.file.path)).toEqual([
      `${dbPath}#ses_shared`,
      `${dbPath}#ses_v2`
    ])

    const sharedJson = join(root, 'storage', 'session', 'ses_shared.json')
    const opencode: SessionFileDiscovery = {
      agent: 'opencode',
      rootDir: join(root, 'storage', 'session'),
      files: [...v1.map((candidate) => candidate.file), jsonFile(sharedJson)],
      scopeFiles: [...v1.map((candidate) => candidate.file), jsonFile(sharedJson)]
    }
    const opencode2: SessionFileDiscovery = {
      agent: 'opencode2',
      rootDir: join(root, 'storage'),
      files: v2.map((candidate) => candidate.file),
      scopeFiles: v2.map((candidate) => candidate.file)
    }
    const kept = omitOpenCodeSessionsClaimedByOpenCode2(opencode, opencode2)
    expect(kept.files.map((file) => file.path)).toEqual([
      `${dbPath}#ses_v1`,
      `${dbPath}#ses_archived`
    ])
    expect(kept.scopeFiles?.map((file) => file.path)).toEqual([
      `${dbPath}#ses_v1`,
      `${dbPath}#ses_archived`
    ])
  })

  it('keeps a shared session on OpenCode 2 when it falls outside only the v2 window', async () => {
    const root = await mkdtemp(join(tmpdir(), 'orca-opencode-window-'))
    roots.push(root)
    const dbPath = join(root, 'opencode.db')
    const db = new SyncDatabase(dbPath)
    db.exec(`
      CREATE TABLE session (
        id TEXT PRIMARY KEY,
        parent_id TEXT,
        time_created INTEGER NOT NULL,
        time_updated INTEGER NOT NULL,
        time_archived INTEGER
      );
      CREATE TABLE session_v2 (
        id TEXT PRIMARY KEY,
        parent_id TEXT,
        time_created INTEGER NOT NULL,
        time_updated INTEGER NOT NULL,
        time_archived INTEGER
      );
    `)
    const insertV1 = db.prepare(
      'INSERT INTO session (id, parent_id, time_created, time_updated, time_archived) VALUES (?, NULL, 1, ?, NULL)'
    )
    const insertV2 = db.prepare(
      'INSERT INTO session_v2 (id, parent_id, time_created, time_updated, time_archived) VALUES (?, NULL, 1, ?, NULL)'
    )
    insertV1.run('ses_shared', 5_000)
    insertV1.run('ses_old', 1_000)
    insertV2.run('ses_newer', 9_000)
    insertV2.run('ses_shared', 2_000)
    db.close()

    const issues: AiVaultScanIssue[] = []
    const [v1, v2] = await Promise.all([
      listOpenCodeSqliteSessions({ dbPaths: [dbPath], limit: 1, issues }),
      listOpenCode2SqliteSessions({ dbPaths: [dbPath], limit: 1, issues })
    ])
    expect(issues).toEqual([])
    expect(v1.map((candidate) => candidate.file.path)).toEqual([`${dbPath}#ses_shared`])
    expect(v2.map((candidate) => candidate.file.path)).toEqual([`${dbPath}#ses_newer`])

    const opencode: SessionFileDiscovery = {
      agent: 'opencode',
      rootDir: root,
      files: v1.map((candidate) => candidate.file)
    }
    const opencode2: SessionFileDiscovery = {
      agent: 'opencode2',
      rootDir: root,
      files: v2.map((candidate) => candidate.file)
    }
    const owned = includeSharedOpenCode2SessionsOutsideWindow(opencode, opencode2, [dbPath])
    const kept = omitOpenCodeSessionsClaimedByOpenCode2(opencode, owned)
    expect(kept.files).toEqual([])
    expect(owned.files.map((file) => file.path)).toEqual([
      `${dbPath}#ses_newer`,
      `${dbPath}#ses_shared`
    ])
    const scopedOwned = includeSharedOpenCode2SessionsOutsideWindow(
      { ...opencode, scopeFiles: [] },
      { ...opencode2, scopeFiles: [] },
      [dbPath]
    )
    expect(scopedOwned.scopeFiles).toEqual([])
  })
})

function jsonFile(path: string) {
  return { path, mtimeMs: 1_000, modifiedAt: '1970-01-01T00:00:01.000Z' }
}
