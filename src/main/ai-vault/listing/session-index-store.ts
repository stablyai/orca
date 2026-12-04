import { createHash, randomUUID } from 'node:crypto'
import type {
  AiVaultListResult,
  AiVaultSession
} from '../../../shared/ai-vault/contracts/ai-vault-types'
import type { SqliteRow } from '../../sqlite/sqlite-statement'
import type SyncDatabase from '../../sqlite/sync-database'
import { hardenSqliteDatabaseFiles } from '../../sqlite/harden-database-files'
import { openVersionedCacheDatabase } from '../../sqlite/versioned-cache-database'
import { createAiVaultScanCancelledError } from '../scan-lifecycle/ai-vault-scan-cancellation'
import { isStoredAiVaultSession } from './session-list-result-validation'
import {
  recoverPartialCatalog,
  storedDirectorySnapshot,
  writeDirectoryIssues,
  type PartialCatalogQuery
} from './session-index-partial'

const schema = `
  CREATE TABLE IF NOT EXISTS meta(key TEXT PRIMARY KEY, value TEXT NOT NULL);
  INSERT OR IGNORE INTO meta VALUES ('revision', '0');
  CREATE TABLE IF NOT EXISTS scans(
    ticket INTEGER PRIMARY KEY AUTOINCREMENT, scope TEXT NOT NULL, owner TEXT NOT NULL);
  CREATE INDEX IF NOT EXISTS scope_scans ON scans(scope,ticket);
  CREATE TABLE IF NOT EXISTS views(
    scope TEXT PRIMARY KEY, revision INTEGER, project_revision INTEGER, digest TEXT, scanned_at TEXT,
    hidden_row_count INTEGER, scan_ticket INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS view_issues(scope TEXT PRIMARY KEY, digest TEXT NOT NULL, body TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS rows(
    scope TEXT, id TEXT, position INTEGER, digest TEXT, body TEXT, PRIMARY KEY(scope,id));
  CREATE INDEX IF NOT EXISTS ordered_rows ON rows(scope,position);
`
// Bound reservations abandoned by killed scanner processes independently of the eight cached views.
const MAX_PENDING_SCANS = 128
const sha = (value: string) => createHash('sha256').update(value).digest('hex')
const viewHash = (hiddenRowCount: number | null, issues: string | null) => {
  const hash = createHash('sha256').update(JSON.stringify(hiddenRowCount)).update('\n')
  return issues === null ? hash : hash.update(issues).update('\n')
}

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
  private readonly owner = randomUUID()
  private readonly db: SyncDatabase
  constructor(path: string) {
    this.db = openVersionedCacheDatabase(path, { version: 4, sql: schema, directoryMode: 0o700 })
    hardenSqliteDatabaseFiles(path)
  }

  close(): void {
    try {
      this.db.prepare('DELETE FROM scans WHERE owner=?').run(this.owner)
    } catch (error) {
      console.warn('[ai-vault] session index scan ticket cleanup failed', error)
    } finally {
      this.db.close()
    }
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

  private generation(): number {
    return storedCount(
      Number(this.db.prepare("SELECT value FROM meta WHERE key='revision'").get()?.value)
    )
  }

  private latestTicket(): number {
    return storedCount(
      this.db.prepare("SELECT seq FROM sqlite_sequence WHERE name='scans'").get()?.seq ?? 0
    )
  }

  beginScan(scope: string): number {
    return this.transaction('BEGIN IMMEDIATE', () => {
      const row = this.db
        .prepare('INSERT INTO scans(scope,owner) VALUES(?,?) RETURNING ticket')
        .get(scope, this.owner)
      this.db
        .prepare(
          'DELETE FROM scans WHERE ticket IN (SELECT ticket FROM scans ORDER BY ticket DESC LIMIT -1 OFFSET ?)'
        )
        .run(MAX_PENDING_SCANS)
      return storedCount(row?.ticket)
    })
  }

  releaseScan(ticket: number): void {
    this.db.prepare('DELETE FROM scans WHERE ticket=? AND owner=?').run(ticket, this.owner)
  }

  invalidate(scope?: string): void {
    this.transaction('BEGIN IMMEDIATE', () => {
      this.db.exec("UPDATE meta SET value=value+1 WHERE key='revision'")
      if (scope === undefined) {
        this.db.exec(
          'DELETE FROM scans; DELETE FROM rows; DELETE FROM views; DELETE FROM view_issues'
        )
      } else {
        this.removeScope(scope)
      }
    })
  }

  private removeScope(scope: SqliteRow[string]): void {
    this.db.prepare('DELETE FROM scans WHERE scope=?').run(scope)
    this.db.prepare('DELETE FROM rows WHERE scope=?').run(scope)
    this.db.prepare('DELETE FROM views WHERE scope=?').run(scope)
    this.db.prepare('DELETE FROM view_issues WHERE scope=?').run(scope)
  }

  private view(scope: string): SqliteRow | undefined {
    return this.db
      .prepare(
        'SELECT views.*, view_issues.body AS issues FROM views LEFT JOIN view_issues USING(scope,digest) WHERE scope=?'
      )
      .get(scope)
  }

  read(scope: string): AiVaultListResult | null {
    return this.transaction('BEGIN', () => this.currentView(scope))
  }

  private currentView(scope: string, includeOverflow = false): AiVaultListResult | null {
    const view = this.view(scope)
    if (!view) {
      return null
    }
    const revisions = storedRevisions(view, this.generation(), this.latestTicket())
    if (!revisions) {
      throw new Error('Invalid session index revisions')
    }
    return this.readView(scope, view, revisions, includeOverflow)
  }

  private readView(
    scope: string,
    view: SqliteRow,
    { hostIndex, projectIndex }: { hostIndex: number; projectIndex: number },
    includeOverflow: boolean
  ): AiVaultListResult {
    if (
      typeof view.scanned_at !== 'string' ||
      typeof view.digest !== 'string' ||
      (view.issues !== null && typeof view.issues !== 'string')
    ) {
      throw new Error('Unreadable session checkpoint')
    }
    const hiddenRowCount =
      view.hidden_row_count === null ? null : storedCount(view.hidden_row_count)
    const sessions: AiVaultSession[] = []
    const hash = viewHash(hiddenRowCount, view.issues)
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
    const snapshot = storedDirectorySnapshot(view.issues, sessions, includeOverflow)
    return {
      ...snapshot,
      ...(hiddenRowCount !== null ? { hiddenRowCount } : {}),
      scannedAt: view.scanned_at,
      sessionIndex: snapshot.issues.length
        ? undefined
        : {
            project: { hostId: 'local', projectId: scope },
            hostIndex,
            projectIndex,
            fingerprint: view.digest
          }
    }
  }

  record(
    scope: string,
    scanned: AiVaultListResult,
    ticket: number,
    query?: PartialCatalogQuery
  ): AiVaultListResult {
    return this.transaction('BEGIN IMMEDIATE', () => {
      const reserved = this.db
        .prepare('DELETE FROM scans WHERE ticket=? AND scope=? AND owner=?')
        .run(ticket, scope, this.owner).changes
      if (!reserved) {
        try {
          const current = this.currentView(scope)
          if (current) {
            return current
          }
        } catch (error) {
          console.warn('[ai-vault] replacement session index read failed', error)
        }
        throw createAiVaultScanCancelledError()
      }
      if (scanned.cancelled || scanned.unchanged) {
        return scanned
      }
      const { result, rows } = scanned.issues.length
        ? recoverPartialCatalog(scanned, scope, query, (key) => this.currentView(key, true))
        : { result: scanned, rows: scanned.sessions }
      if (!rows) {
        return result
      }
      const currentGeneration = this.generation()
      const prior = this.view(scope)
      const revisions = prior && storedRevisions(prior, currentGeneration, this.latestTicket())
      this.db.prepare('DELETE FROM scans WHERE scope=? AND ticket<?').run(scope, ticket)
      const hiddenRowCount =
        result.hiddenRowCount === undefined ? null : storedCount(result.hiddenRowCount)
      const issueBody = result.issues.length
        ? JSON.stringify({ issues: result.issues, visibleRows: result.sessions.length })
        : null
      const hash = viewHash(hiddenRowCount, issueBody)
      const old = new Set(
        this.db
          .prepare('SELECT id FROM rows WHERE scope=?')
          .all(scope)
          .map((row) => row.id)
      )
      const put = this.db.prepare(
        `INSERT INTO rows(scope,id,position,digest,body) VALUES(?,?,?,?,?)
         ON CONFLICT(scope,id) DO UPDATE SET position=excluded.position, digest=excluded.digest, body=excluded.body
         WHERE rows.position IS NOT excluded.position OR rows.digest IS NOT excluded.digest OR rows.body IS NOT excluded.body`
      )
      const seen = new Set<string>()
      for (const [position, session] of rows.entries()) {
        if (seen.has(session.id)) {
          throw new Error('Duplicate session in history index')
        }
        seen.add(session.id)
        const body = JSON.stringify(session)
        const digest = sha(body)
        hash.update(digest)
        put.run(scope, session.id, position, digest, body)
        old.delete(session.id)
      }
      for (const id of old) {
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
      writeDirectoryIssues(this.db, scope, fingerprint, issueBody)
      // Keep recently scanned views. The provider journal remains the source for evicted scopes.
      const evicted = this.db
        .prepare(
          'SELECT scope FROM views WHERE scope<>? ORDER BY scanned_at DESC, scan_ticket DESC LIMIT -1 OFFSET 7'
        )
        .all(scope)
      for (const row of evicted) {
        this.removeScope(row.scope)
      }
      if (issueBody) {
        return result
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
