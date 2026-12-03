import { createHash } from 'node:crypto'
import type {
  AiVaultListResult,
  AiVaultSession
} from '../../../shared/ai-vault/contracts/ai-vault-types'
import type { SqliteRow } from '../../sqlite/sqlite-statement'
import type SyncDatabase from '../../sqlite/sync-database'
import { hardenSqliteDatabaseFiles } from '../../sqlite/harden-database-files'
import { openVersionedCacheDatabase } from '../../sqlite/versioned-cache-database'
import { isStoredAiVaultSession } from './session-list-result-validation'

const schema = `
  CREATE TABLE IF NOT EXISTS meta(key TEXT PRIMARY KEY, value TEXT NOT NULL);
  INSERT OR IGNORE INTO meta VALUES ('revision', '0');
  INSERT OR IGNORE INTO meta VALUES ('scan_ticket', '0'), ('last_removal', '0');
  CREATE TABLE IF NOT EXISTS views(
    scope TEXT PRIMARY KEY, revision INTEGER, project_revision INTEGER, digest TEXT, scanned_at TEXT,
    hidden_row_count INTEGER, scan_ticket INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS rows(
    scope TEXT, id TEXT, position INTEGER, digest TEXT, body TEXT, PRIMARY KEY(scope,id));
  CREATE INDEX IF NOT EXISTS ordered_rows ON rows(scope,position);
`
const sha = (value: string) => createHash('sha256').update(value).digest('hex')
const viewHash = (hiddenRowCount: number | null) =>
  createHash('sha256').update(JSON.stringify(hiddenRowCount)).update('\n')

function isStoredCount(value: unknown, maximum: number): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= maximum
}

function storedCount(value: unknown): number {
  if (!isStoredCount(value, Number.MAX_SAFE_INTEGER)) {
    throw new Error('Invalid session index count')
  }
  return value
}

function storedRevisions(view: SqliteRow, generation: number, latestTicket: number) {
  const { revision: hostIndex, project_revision: projectIndex, scan_ticket: ticket } = view
  return isStoredCount(hostIndex, generation) &&
    isStoredCount(projectIndex, hostIndex) &&
    isStoredCount(ticket, latestTicket) &&
    ticket > 0
    ? { hostIndex, projectIndex, ticket }
    : null
}

/** Owned by the scanner child. A view is an exact query including its roots and depth. */
export class SessionIndexStore {
  private readonly db: SyncDatabase
  constructor(path: string) {
    this.db = openVersionedCacheDatabase(path, { version: 3, sql: schema, directoryMode: 0o700 })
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

  private counter(key: 'revision' | 'scan_ticket' | 'last_removal'): number {
    return storedCount(
      Number(this.db.prepare('SELECT value FROM meta WHERE key=?').get(key)?.value)
    )
  }

  beginScan(): number {
    const next = this.db
      .prepare("UPDATE meta SET value=value+1 WHERE key='scan_ticket' RETURNING value")
      .get()
    return storedCount(Number(next?.value))
  }

  invalidate(scope?: string): void {
    this.transaction('BEGIN IMMEDIATE', () => {
      this.db.exec("UPDATE meta SET value=value+1 WHERE key='revision'")
      this.rememberRemoval()
      if (scope === undefined) {
        this.db.exec('DELETE FROM rows; DELETE FROM views')
      } else {
        this.removeScope(scope)
      }
    })
  }

  private removeScope(scope: string): void {
    this.db.prepare('DELETE FROM rows WHERE scope=?').run(scope)
    this.db.prepare('DELETE FROM views WHERE scope=?').run(scope)
  }

  private rememberRemoval(): void {
    this.db.exec(
      "UPDATE meta SET value=(SELECT value FROM meta WHERE key='scan_ticket') WHERE key='last_removal'"
    )
  }

  private view(scope: string): SqliteRow | undefined {
    return this.db
      .prepare(
        'SELECT revision, project_revision, digest, scanned_at, hidden_row_count, scan_ticket FROM views WHERE scope=?'
      )
      .get(scope)
  }

  read(scope: string): AiVaultListResult | null {
    return this.transaction('BEGIN', () => {
      const view = this.view(scope)
      if (!view) {
        return null
      }
      const revisions = storedRevisions(view, this.counter('revision'), this.counter('scan_ticket'))
      if (!revisions) {
        throw new Error('Invalid session index revisions')
      }
      return this.readView(scope, view, revisions)
    })
  }

  private readView(
    scope: string,
    view: SqliteRow,
    { hostIndex, projectIndex }: { hostIndex: number; projectIndex: number }
  ): AiVaultListResult {
    if (typeof view.scanned_at !== 'string' || typeof view.digest !== 'string') {
      throw new Error('Unreadable session checkpoint')
    }
    const hiddenRowCount =
      view.hidden_row_count === null ? null : storedCount(view.hidden_row_count)
    const sessions: AiVaultSession[] = []
    const hash = viewHash(hiddenRowCount)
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
      ...(hiddenRowCount !== null ? { hiddenRowCount } : {}),
      scannedAt: view.scanned_at,
      sessionIndex: {
        project: { hostId: 'local', projectId: scope },
        hostIndex,
        projectIndex,
        fingerprint: view.digest
      }
    }
  }

  record(scope: string, result: AiVaultListResult, ticket: number): AiVaultListResult {
    if (result.issues.length || result.cancelled || result.unchanged) {
      return result
    }
    return this.transaction('BEGIN IMMEDIATE', () => {
      const currentGeneration = this.counter('revision')
      const latestTicket = this.counter('scan_ticket')
      if (!isStoredCount(ticket, latestTicket) || ticket === 0) {
        throw new Error('Invalid session scan ticket')
      }
      const prior = this.view(scope)
      const revisions = prior && storedRevisions(prior, currentGeneration, latestTicket)
      if (prior && revisions && revisions.ticket >= ticket) {
        return this.readView(scope, prior, revisions)
      }
      if (prior && !revisions) {
        this.removeScope(scope)
        this.rememberRemoval()
        if (ticket !== latestTicket) {
          return result
        }
      } else if (!prior && ticket <= this.counter('last_removal')) {
        // A removed view has no ticket left to reject pre-invalidation or pre-eviction scans.
        return result
      }
      const hiddenRowCount =
        result.hiddenRowCount === undefined ? null : storedCount(result.hiddenRowCount)
      const hash = viewHash(hiddenRowCount)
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
      const changed = !revisions || prior?.digest !== fingerprint
      const hostIndex = changed ? currentGeneration + 1 : revisions.hostIndex
      const projectIndex = (revisions?.projectIndex ?? 0) + Number(changed)
      if (changed) {
        this.db.prepare("UPDATE meta SET value=? WHERE key='revision'").run(hostIndex)
      }
      this.db
        .prepare('INSERT OR REPLACE INTO views VALUES(?,?,?,?,?,?,?)')
        .run(scope, hostIndex, projectIndex, fingerprint, result.scannedAt, hiddenRowCount, ticket)
      // Keep recently scanned views. The provider journal remains the source for evicted scopes.
      if (
        this.db
          .prepare(
            'DELETE FROM views WHERE scope IN (SELECT scope FROM views ORDER BY scanned_at DESC LIMIT -1 OFFSET 8)'
          )
          .run().changes
      ) {
        this.db.exec('DELETE FROM rows WHERE scope NOT IN (SELECT scope FROM views)')
        this.rememberRemoval()
      }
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
