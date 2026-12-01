import { createHash } from 'node:crypto'
import type {
  AiVaultListResult,
  AiVaultSession
} from '../../../shared/ai-vault/contracts/ai-vault-types'
import type SyncDatabase from '../../sqlite/sync-database'
import { hardenSqliteDatabaseFiles } from '../../sqlite/harden-database-files'
import { openVersionedCacheDatabase } from '../../sqlite/versioned-cache-database'
import { isStoredAiVaultSession } from './session-list-result-validation'

const schema = `
  CREATE TABLE IF NOT EXISTS meta(key TEXT PRIMARY KEY, value TEXT NOT NULL);
  INSERT OR IGNORE INTO meta VALUES ('revision', '0');
  CREATE TABLE IF NOT EXISTS views(
    scope TEXT PRIMARY KEY, revision INTEGER, project_revision INTEGER, digest TEXT, scanned_at TEXT);
  CREATE TABLE IF NOT EXISTS rows(
    scope TEXT, id TEXT, position INTEGER, digest TEXT, body TEXT, PRIMARY KEY(scope,id));
  CREATE INDEX IF NOT EXISTS ordered_rows ON rows(scope,position);
`
const sha = (value: string) => createHash('sha256').update(value).digest('hex')

/** Owned by the scanner child. A view is an exact query including its roots and depth. */
export class SessionIndexStore {
  private readonly db: SyncDatabase
  constructor(path: string) {
    this.db = openVersionedCacheDatabase(path, { version: 1, sql: schema, directoryMode: 0o700 })
    hardenSqliteDatabaseFiles(path)
  }

  close(): void {
    this.db.close()
  }

  private transaction<T>(begin: string, run: () => T): T {
    this.db.exec(begin)
    try {
      const value = run()
      this.db.exec('COMMIT')
      return value
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }

  generation(): number {
    return Number(this.db.prepare("SELECT value FROM meta WHERE key='revision'").get()?.value)
  }

  invalidate(scope?: string): void {
    this.transaction('BEGIN IMMEDIATE', () => {
      this.db.exec("UPDATE meta SET value=value+1 WHERE key='revision'")
      if (scope === undefined) {
        this.db.exec('DELETE FROM rows; DELETE FROM views')
      } else {
        this.db.prepare('DELETE FROM rows WHERE scope=?').run(scope)
        this.db.prepare('DELETE FROM views WHERE scope=?').run(scope)
      }
    })
  }

  read(scope: string): AiVaultListResult | null {
    return this.transaction('BEGIN', () => {
      const view = this.db
        .prepare('SELECT revision, project_revision, digest, scanned_at FROM views WHERE scope=?')
        .get(scope)
      if (!view) {
        return null
      }
      if (typeof view.scanned_at !== 'string' || typeof view.digest !== 'string') {
        throw new Error('Unreadable session checkpoint')
      }
      const sessions: AiVaultSession[] = []
      const hash = createHash('sha256')
      for (const row of this.db
        .prepare('SELECT body, digest FROM rows WHERE scope=? ORDER BY position')
        .iterate(scope)) {
        if (
          typeof row.body !== 'string' ||
          typeof row.digest !== 'string' ||
          sha(row.body) !== row.digest
        ) {
          throw new Error('Invalid cached session digest')
        }
        hash.update(row.digest)
        const session: unknown = JSON.parse(row.body)
        if (!isStoredAiVaultSession(session)) {
          throw new Error('Invalid cached session')
        }
        sessions.push(session)
      }
      if (hash.digest('hex') !== view.digest) {
        throw new Error('Invalid session index digest')
      }
      return {
        sessions,
        issues: [],
        scannedAt: view.scanned_at,
        sessionIndex: {
          project: { hostId: 'local', projectId: scope },
          hostIndex: Number(view.revision),
          projectIndex: Number(view.project_revision),
          fingerprint: view.digest
        }
      }
    })
  }

  record(scope: string, result: AiVaultListResult, generation: number): AiVaultListResult {
    if (result.issues.length || result.cancelled || result.unchanged) {
      return result
    }
    return this.transaction('BEGIN IMMEDIATE', () => {
      if (this.generation() !== generation) {
        return result
      }
      const prior = this.db
        .prepare('SELECT revision, project_revision, digest FROM views WHERE scope=?')
        .get(scope)
      const hash = createHash('sha256')
      const retained = this.db
        .prepare('SELECT id, digest, position FROM rows WHERE scope=?')
        .all(scope)
      const old = new Map(retained.map((row) => [row.id, row]))
      const put = this.db.prepare(
        'INSERT OR REPLACE INTO rows(scope,id,position,digest,body) VALUES(?,?,?,?,?)'
      )
      const seen = new Set<string>()
      for (const [position, session] of result.sessions.entries()) {
        if (seen.has(session.id)) {
          throw new Error('Duplicate session in history index')
        }
        seen.add(session.id)
        const body = JSON.stringify(session)
        const digest = sha(body)
        hash.update(digest)
        const before = old.get(session.id)
        if (!before || digest !== before.digest) {
          put.run(scope, session.id, position, digest, body)
        } else if (before.position !== position) {
          this.db
            .prepare('UPDATE rows SET position=? WHERE scope=? AND id=?')
            .run(position, scope, session.id)
        }
        old.delete(session.id)
      }
      for (const id of old.keys()) {
        this.db.prepare('DELETE FROM rows WHERE scope=? AND id=?').run(scope, id)
      }
      const fingerprint = hash.digest('hex')
      const changed = prior?.digest !== fingerprint
      const hostIndex = changed ? generation + 1 : Number(prior?.revision)
      const projectIndex = Number(prior?.project_revision ?? 0) + Number(changed)
      if (changed) {
        this.db.prepare("UPDATE meta SET value=? WHERE key='revision'").run(hostIndex)
      }
      this.db
        .prepare('INSERT OR REPLACE INTO views VALUES(?,?,?,?,?)')
        .run(scope, hostIndex, projectIndex, fingerprint, result.scannedAt)
      // Keep recently scanned views. The provider journal remains the source for evicted scopes.
      this.db.exec(
        'DELETE FROM views WHERE scope IN (SELECT scope FROM views ORDER BY scanned_at DESC LIMIT -1 OFFSET 8); DELETE FROM rows WHERE scope NOT IN (SELECT scope FROM views)'
      )
      return {
        ...result,
        sessionIndex: {
          project: { hostId: 'local', projectId: scope },
          hostIndex,
          projectIndex,
          fingerprint
        }
      }
    })
  }
}
