// COMPAT(vibe-usage-v1): Older profiles store usage in orca-usage/v1. Remove once all events are in SQLite and no supported writer publishes v1 files.
import { basename, dirname } from 'node:path'
import type SyncDatabase from '../../sqlite/sync-database'
import type { SqliteRow } from '../../sqlite/sqlite-statement'
import { ledgerTransaction, openVibeLedger } from './ledger-database'
import {
  legacyDirectoryStamp,
  newLegacyPaths,
  planLegacyMembership,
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

const columns = 'SELECT path,fingerprint,session_id FROM legacy'

function auditPage(db: SyncDatabase, cursor: string, size: number, names?: string[]) {
  if (names) {
    // Removed names from the old mirror must not consume slots in the new sweep.
    const start = Math.max(
      0,
      names.findIndex((name) => name > cursor)
    )
    const page = names.slice(start, start + size)
    if (page.length < size) {
      page.push(...names.slice(0, size - page.length))
    }
    const rows = db
      .prepare(`${columns} WHERE path IN (SELECT value FROM json_each(?))`)
      .all(JSON.stringify(page))
    return { rows, count: page.length, cursor: page.at(-1) ?? '' }
  }
  const select = db.prepare(`${columns} WHERE path>? ORDER BY path LIMIT ?`)
  const rows = select.all(cursor, size)
  if (cursor && rows.length < size) {
    rows.push(...select.all('', size - rows.length))
  }
  return { rows, count: rows.length, cursor: String(rows.at(-1)?.path ?? '') }
}

async function importChanges(
  db: SyncDatabase,
  root: string,
  stamp: string,
  onFilesScanned?: (n: number) => void,
  onUnavailable?: () => void
) {
  const state = db.prepare(checkpointQuery).get()
  // The earlier importer stored denied first reads as 'unread'; revisit that mirror in bounded pages.
  const checkpointStamp = `v2:${stamp}`
  const now = Date.now()
  const age = now - Number(state?.checked_at)
  const auditDue =
    stamp !== 'absent' && state?.remaining === 0 && (age < 0 || age >= AUDIT_INTERVAL)
  let membership: ReturnType<typeof planLegacyMembership> | undefined
  if (state?.stamp !== checkpointStamp || auditDue) {
    const names = await readLegacyNames(root, stamp)
    if (names === null || stamp !== (await legacyDirectoryStamp(root))) {
      onUnavailable?.()
      return
    }
    membership = planLegacyMembership(db, names, !state)
  }
  const cold = !state || Number(state.checked_at) === 0
  const files = membership?.names.size ?? Number(state?.files)
  // Any directory change can include an atomic replacement, even when a new filename appears too.
  let remaining = membership || cold ? files : Number(state?.remaining)
  let cursor = String(state?.cursor ?? '')
  const rows = new Map<string, SqliteRow>()
  if (cold && membership) {
    for (const name of membership.names) {
      rows.set(name, { path: name, fingerprint: '' })
    }
    for (const row of db.prepare(columns).iterate()) {
      const path = String(row.path)
      const name = basename(path)
      if ((path === name || dirname(path) === root) && membership.names.has(name)) {
        rows.set(name, row)
      }
    }
    remaining = 0
  } else {
    const pending = db
      .prepare(`${columns} WHERE fingerprint='' ORDER BY path LIMIT ?`)
      .all(PAGE)
      .filter((row) => !membership || membership.names.has(String(row.path)))
    if (membership && pending.length < PAGE) {
      for (const path of newLegacyPaths(db, membership, PAGE - pending.length)) {
        pending.push({ path, fingerprint: '' })
      }
    }
    // A denied path rotates behind other retries and never uses the new-publication budget.
    pending.push(
      ...db.prepare(`${columns} WHERE fingerprint='retry' ORDER BY rowid LIMIT ?`).all(PAGE)
    )
    if (remaining) {
      const pageSize = cold ? remaining : Math.min(PAGE, remaining)
      const page = auditPage(db, cursor, pageSize, membership?.orderedNames)
      cursor = page.cursor
      remaining = page.count ? remaining - page.count : 0
      pending.push(
        ...page.rows.filter((row) => row.fingerprint !== '' && row.fingerprint !== 'retry')
      )
    }
    for (const row of pending) {
      const name = String(row.path)
      if (!membership || membership.names.has(name)) {
        rows.set(name, row)
      }
    }
  }
  if (!membership && !rows.size && remaining === Number(state?.remaining)) {
    return
  }
  const retry: string[] = []
  const updates = new Map<string, MistralVibeUsagePersistedFile>()
  for (const [name, row] of rows) {
    const fingerprint = String(row.fingerprint)
    const current = await readLegacyObservation(root, name, fingerprint)
    if (!current) {
      retry.push(name)
    } else if (current.fingerprint !== fingerprint) {
      updates.set(name, current)
    }
    onFilesScanned?.(1)
  }
  if (stamp !== (await legacyDirectoryStamp(root))) {
    onUnavailable?.()
    return
  }
  ledgerTransaction(db, () => {
    assertRevision(db, state)
    const dirty = membership
      ? updateLegacyMembership(db, root, membership, !state)
      : new Set<string>()
    for (const name of retry) {
      // Preserve the last accepted body. A new rowid moves this path to the back of the retry queue.
      db.prepare(`INSERT OR REPLACE INTO legacy(path,fingerprint,session_id,body)
        SELECT path,'retry',session_id,body FROM legacy WHERE path=?`).run(name)
    }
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
    const checkedAt =
      cold || ((membership || Number(state?.remaining) > 0) && remaining === 0)
        ? now
        : Number(state?.checked_at)
    db.prepare(`INSERT INTO legacy_refresh(id,revision,stamp,files,remaining,cursor,checked_at)
      VALUES(1,1,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET revision=revision+1,stamp=excluded.stamp,
      files=excluded.files,remaining=excluded.remaining,cursor=excluded.cursor,checked_at=excluded.checked_at`).run(
      checkpointStamp,
      files,
      remaining,
      cursor,
      checkedAt
    )
  })
  if (retry.length || db.prepare("SELECT 1 FROM legacy WHERE fingerprint='retry' LIMIT 1").get()) {
    onUnavailable?.()
  }
}

export async function openLedgerForScan(
  userData: string,
  home: string,
  onFilesScanned?: (n: number) => void,
  onUnavailable?: () => void
): Promise<SyncDatabase | null> {
  const root = vibeLiveUsageRoot(home)
  const stamp = await legacyDirectoryStamp(root)
  if (stamp === null) {
    onUnavailable?.()
  }
  const db = await openVibeLedger(userData, home, stamp !== null && stamp !== 'absent')
  if (!db) {
    return null
  }
  try {
    if (stamp !== null) {
      await importChanges(db, root, stamp, onFilesScanned, onUnavailable)
    }
    db.exec('BEGIN')
    return db
  } catch (error) {
    db.close()
    throw error
  }
}
