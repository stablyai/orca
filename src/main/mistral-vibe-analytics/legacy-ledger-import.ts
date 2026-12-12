import type SyncDatabase from '../sqlite/sync-database'
import type { SqliteRow } from '../sqlite/sqlite-statement'
import { ledgerTransaction, openVibeLedger } from './ledger-database'
import {
  legacyDirectoryStamp,
  readLegacyNames,
  updateLegacyMembership
} from './legacy-ledger-membership'
import { readLegacyObservation, vibeLiveUsageRoot } from './live-usage-index'
import type { MistralVibeUsagePersistedFile } from './types'

const PAGE = 256
const AUDIT_INTERVAL = 24 * 60 * 60_000
const checkpointQuery =
  'SELECT revision,stamp,files,remaining,cursor,checked_at FROM legacy_refresh WHERE id=1'

function assertRevision(db: SyncDatabase, expected: SqliteRow | undefined) {
  if (
    db.prepare('SELECT revision FROM legacy_refresh WHERE id=1').get()?.revision !==
    expected?.revision
  ) {
    throw new Error('Vibe usage import changed during the scan. Retry the refresh.')
  }
}

function invalidateSessions(db: SyncDatabase, dirty: Set<string>) {
  for (const id of dirty) {
    if (
      !db.prepare('SELECT 1 FROM legacy WHERE session_id=? LIMIT 1').get(id) &&
      !db.prepare('SELECT 1 FROM events WHERE session_id=? LIMIT 1').get(id)
    ) {
      db.prepare('DELETE FROM sessions WHERE id=?').run(id)
    } else {
      db.prepare(`INSERT INTO sessions(id,revision) VALUES(?,lower(hex(randomblob(16))))
        ON CONFLICT(id) DO UPDATE SET revision=excluded.revision`).run(id)
    }
  }
}

async function importChanges(
  db: SyncDatabase,
  root: string,
  stamp: string,
  onFilesScanned?: (n: number) => void
) {
  let state = db.prepare(checkpointQuery).get()
  const now = Date.now()
  const age = now - Number(state?.checked_at)
  // Recheck names once per scheduled audit even on filesystems with coarse timestamps.
  const auditDue =
    stamp !== 'absent' && state?.remaining === 0 && (age < 0 || age >= AUDIT_INTERVAL)
  if (state?.stamp !== stamp || auditDue) {
    const names = await readLegacyNames(root, stamp)
    const stable = stamp === (await legacyDirectoryStamp(root))
    state = ledgerTransaction(db, () => {
      assertRevision(db, state)
      const { dirty, membershipChanged } = updateLegacyMembership(db, root, names, !state)
      invalidateSessions(db, dirty)
      // A stamp change with identical names may be an atomic replacement anywhere in the directory.
      const remaining =
        !state || auditDue || !membershipChanged
          ? names.length
          : Math.min(names.length, Number(state.remaining))
      db.prepare(`INSERT INTO legacy_refresh(id,revision,stamp,files,remaining,cursor,checked_at)
        VALUES(1,1,?,?,?,'',0) ON CONFLICT(id) DO UPDATE SET revision=revision+1,
        stamp=excluded.stamp,files=excluded.files,remaining=excluded.remaining`).run(
        stable ? stamp : 'retry',
        names.length,
        remaining
      )
      return db.prepare(checkpointQuery).get()!
    })
  }
  const cold = Number(state.checked_at) === 0
  let remaining = cold ? Number(state.files) : Number(state.remaining)
  let cursor = String(state.cursor)
  const columns = 'SELECT path,fingerprint,session_id FROM legacy'
  // Newly published rows take a separate budget, even during a long sweep of existing files.
  const pending = cold
    ? []
    : db.prepare(`${columns} WHERE fingerprint='' ORDER BY path LIMIT ?`).all(PAGE)
  const rows = new Map(pending.map((row) => [String(row.path), row]))
  const auditing = remaining > 0
  if (remaining) {
    const pageSize = cold ? remaining : Math.min(PAGE, remaining)
    const page = db.prepare(`${columns} WHERE path>? ORDER BY path LIMIT ?`)
    const audit = page.all(cursor, pageSize)
    if (cursor && audit.length < pageSize) {
      audit.push(...page.all('', pageSize - audit.length))
    }
    for (const row of audit) {
      if (cold || row.fingerprint !== '') {
        rows.set(String(row.path), row)
      }
    }
    cursor = audit.length ? String(audit.at(-1)!.path) : ''
    remaining = audit.length ? remaining - audit.length : 0
  }
  if (!cold && !rows.size && !remaining && !auditDue) {
    return
  }
  const updates = new Map<string, MistralVibeUsagePersistedFile>()
  for (const [name, row] of rows) {
    const fingerprint = String(row.fingerprint)
    const current = await readLegacyObservation(root, name, fingerprint)
    if (current.fingerprint !== fingerprint) {
      updates.set(name, current)
    }
    onFilesScanned?.(1)
  }
  ledgerTransaction(db, () => {
    assertRevision(db, state)
    const dirty = new Set<string>()
    for (const [name, { fingerprint, event }] of updates) {
      const oldId = rows.get(name)?.session_id
      if (typeof oldId === 'string') {
        dirty.add(oldId)
      }
      if (event) {
        dirty.add(event.sessionId)
      }
      db.prepare('UPDATE legacy SET fingerprint=?,session_id=?,body=? WHERE path=?').run(
        fingerprint,
        event?.sessionId ?? null,
        event ? JSON.stringify(event) : null,
        name
      )
    }
    invalidateSessions(db, dirty)
    // Pure additions must not postpone the periodic audit of same-name edits.
    const checkedAt = cold || ((auditing || auditDue) && remaining === 0) ? now : state.checked_at
    db.prepare(`UPDATE legacy_refresh SET revision=revision+1, cursor=?,remaining=?,
      checked_at=? WHERE id=1`).run(cursor, remaining, checkedAt)
  })
}

export async function openLedgerForScan(
  userData: string,
  home: string,
  onFilesScanned?: (n: number) => void
): Promise<SyncDatabase | null> {
  const root = vibeLiveUsageRoot(home)
  const stamp = await legacyDirectoryStamp(root)
  const db = await openVibeLedger(userData, home, stamp !== 'absent')
  if (!db) {
    return null
  }
  try {
    await importChanges(db, root, stamp, onFilesScanned)
    db.exec('BEGIN')
    return db
  } catch (error) {
    db.close()
    throw error
  }
}
