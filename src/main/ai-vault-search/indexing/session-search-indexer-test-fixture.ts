import '../worker/session-search-worker.test-fixture'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import SyncDatabase from '../../sqlite/sync-database'
import { isolatedScanRoots } from '../../ai-vault/scanner-fixtures/session-scanner-test-fixtures'
import type { SessionSearchScanRoots } from '../discovery/session-search-scan-roots'

type SessionSearchIndexerHarness = {
  root: string
  databasePath: string
  roots: SessionSearchScanRoots
  claudeProjectDir: string
  read: <T>(query: (db: SyncDatabase) => T) => T
  write: <T>(query: (db: SyncDatabase) => T) => T
  cleanup: () => Promise<void>
}

export async function openSessionSearchIndexerHarness(
  name: string
): Promise<SessionSearchIndexerHarness> {
  const root = await mkdtemp(join(tmpdir(), `${name}-`))
  const roots = isolatedScanRoots(root)
  const databasePath = join(root, 'index', 'index.sqlite')
  return {
    root,
    databasePath,
    roots,
    claudeProjectDir: join(roots.claudeProjectsDir, 'project'),
    read: (query) => withConnection(databasePath, true, query),
    write: (query) => withConnection(databasePath, false, query),
    cleanup: () => rm(root, { recursive: true, force: true })
  }
}

function withConnection<T>(
  path: string,
  readonlyConnection: boolean,
  query: (db: SyncDatabase) => T
): T {
  const db = new SyncDatabase(path, { readonly: readonlyConnection })
  try {
    return query(db)
  } finally {
    db.close()
  }
}
