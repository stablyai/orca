import {
  closeSync,
  copyFileSync,
  existsSync,
  fstatSync,
  fsyncSync,
  ftruncateSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readSync,
  realpathSync,
  renameSync,
  rmSync,
  statfsSync,
  statSync,
  writeFileSync,
  writeSync,
  type Stats
} from 'node:fs'
import { rm } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { getEnvironmentData } from 'node:worker_threads'
import Database from '../../../sqlite/sync-database'
import {
  isSqliteCorruption,
  isTransientSqliteContention
} from '../../../sqlite/sqlite-read-failure'
import { forgottenJournalChatKey } from '../maintenance/journal-forgotten-chats'
import { JOURNAL_BUSY_TIMEOUT_MS } from './journal-database-saved-chats'
import { JOURNAL_DOMAIN_SCHEMA_VERSION } from './journal-domain-migrations'
import {
  JOURNAL_HOST_START,
  journalDamageMarkPath,
  journalDomainDatabasePath
} from './journal-host-database'

/** The next open creates and fills these again from the rows that were kept. */
const DERIVED = /^journal_(?:ended_turn|prompt_|delivered_prompt)/
/** Bounds the search between damaged pages to about a second per table; it can miss readable rows. */
const MAX_GAP_PROBES = 2000
/** `unused` is a kept copy whose new file could not take its place; the mark names it. */
type RepairAttempt = { unused: string | undefined }
/** Replaced files, locked until this process ends; see `replaceIfDamaged`. */
const replaced: { source: Database.Database; handle: number }[] = []

/**
 * Replaces a damaged chat database with a new file holding the rows still readable, best effort, and
 * keeps the damaged one beside it. Runs on the writer worker before any connection opens. A crash or
 * a full disk at any step leaves the damaged file in place, and the next start tries again.
 */
export async function repairMarkedJournalDatabase(
  stateDirectory: string,
  restoreMeta: (db: Database.Database) => void
): Promise<void> {
  const mark = journalDamageMarkPath(stateDirectory)
  if (!existsSync(mark)) {
    return
  }
  const start = String(getEnvironmentData(JOURNAL_HOST_START) ?? '')
  let marked: string
  try {
    marked = readFileSync(mark, 'utf8')
  } catch (error) {
    // The chats that can still be read must open all the same.
    console.warn('[agent-session-journal] the chat database damage mark cannot be read', error)
    return
  }
  const [triedIn, unused] = marked.split('\n')
  // Each request opens again: one that cannot be repaired is tried and logged once per start.
  if (start && triedIn === start) {
    return
  }
  let work: string | undefined
  const attempt: RepairAttempt = { unused }
  let tried = false
  try {
    // A linked database is replaced where it lies, so the link keeps working.
    const file = realpathSync(journalDomainDatabasePath(stateDirectory))
    if (process.platform === 'win32') {
      // An open file cannot be replaced there, and without the lock a write could be lost.
      throw new Error(`Orca does not repair it on Windows yet and left ${file} as it is`)
    }
    if (unused && existsSync(unused)) {
      // Trying again would add another copy at every start.
      throw new Error(`the new file could not replace ${file}; move ${unused} away to try again`)
    }
    if (statSync(file).nlink > 1) {
      // The swap replaces one name only, and then empties the file behind the others.
      throw new Error(`${file} has more than one hard link; it is left as it is`)
    }
    assertRoomForRepair(file)
    work = mkdtempSync(join(dirname(file), `.journal-domain-import-${process.pid}-`))
    replaceIfDamaged(file, work, attempt, restoreMeta)
    rmSync(mark, { force: true })
  } catch (error) {
    console.warn('[agent-session-journal] repairing the damaged chat database failed', error)
    tried = !isTransientSqliteContention(error)
  }
  try {
    // First, so that a full disk has room for the mark.
    if (work) {
      await rm(work, { recursive: true, force: true })
    }
    if (tried && existsSync(mark)) {
      writeFileSync(mark, `${start}\n${attempt.unused ?? ''}`)
    }
  } catch (error) {
    console.warn('[agent-session-journal] cleaning up after a chat database repair failed', error)
  }
}

function presentFiles(file: string): string[] {
  return ['', '-wal', '-shm'].filter((suffix) => existsSync(`${file}${suffix}`))
}

/** Room for the kept copy and the new file, with some left for the app itself. */
function assertRoomForRepair(file: string): void {
  const size = presentFiles(file).reduce(
    (sum, suffix) => sum + statSync(`${file}${suffix}`).size,
    0
  )
  const { bavail, bsize } = statfsSync(dirname(file))
  if (bavail * bsize < size * 2.2 + 64 * 1024 * 1024) {
    throw new Error('not enough free disk space')
  }
}

/** Throws for a file that must stay as it is. */
function replaceIfDamaged(
  file: string,
  work: string,
  attempt: RepairAttempt,
  restoreMeta: (db: Database.Database) => void
): void {
  const { ino } = statSync(file)
  const source = new Database(file, {
    fileMustExist: true,
    readBigInts: true,
    timeout: JOURNAL_BUSY_TIMEOUT_MS
  })
  let handle: number | undefined
  let swapped = false
  let folded: Stats | undefined
  /** Best effort: a backup put here right after the last check is overwritten; the kept copy stays. */
  const stopIfChanged = (): void => {
    const now = statSync(file, { throwIfNoEntry: false })
    if (now?.ino !== ino || now.size !== folded?.size || now.mtimeMs !== folded.mtimeMs) {
      // Not a failed swap: the next start checks what is there now.
      attempt.unused = undefined
      throw new Error(`something else replaced or changed ${file} meanwhile`)
    }
  }
  try {
    // Kept until the new file is in place: a write by another connection would be missing there.
    source.exec(`PRAGMA main.locking_mode = EXCLUSIVE; PRAGMA checkpoint_fullfsync = ON;
      BEGIN EXCLUSIVE; COMMIT`)
    handle = openSync(file, 'r+')
    if (Number(source.pragma('user_version', { simple: true })) > JOURNAL_DOMAIN_SCHEMA_VERSION) {
      throw new Error('a newer Orca wrote it')
    }
    // Without its list of tables no row can be found.
    source.prepare('SELECT count(sql) FROM sqlite_schema').get()
    let check: unknown
    // Not `quick_check`: it passes an index that names the wrong rows, and saving would still fail.
    readsWhole(() => (check = source.pragma('integrity_check(1)', { simple: true })))
    if (check === 'ok') {
      return
    }
    const kept = join(work, 'damaged.db')
    copyLocked(handle, kept)
    for (const suffix of presentFiles(file).slice(1)) {
      copyFileSync(`${file}${suffix}`, `${kept}${suffix}`)
      syncToDisk(`${kept}${suffix}`)
    }
    // A WAL left beside the new file would be replayed into it, and a busy checkpoint does not throw.
    const checkpoint = source.prepare('PRAGMA main.wal_checkpoint(TRUNCATE)').get()
    const wal = statSync(`${file}-wal`, { throwIfNoEntry: false })
    if (Number(checkpoint?.busy) !== 0 || (wal && wal.size > 0)) {
      throw new Error('its WAL could not be folded')
    }
    folded = statSync(file)
    const repaired = join(work, 'repaired.db')
    const lost = copyReadableRows(source, repaired, restoreMeta)
    const aside = `${file}.corrupt-${Date.now()}`
    presentFiles(kept).forEach((suffix) => renameSync(`${kept}${suffix}`, `${aside}${suffix}`))
    attempt.unused = aside
    // The lock does not stop a person who puts a backup in its place.
    stopIfChanged()
    // Whoever opens the new file starts its own.
    presentFiles(file)
      .slice(1)
      .forEach((suffix) => rmSync(`${file}${suffix}`))
    // Before the name changes: after a power cut an old WAL must not be back beside the new file.
    syncToDisk(dirname(file))
    stopIfChanged()
    renameSync(repaired, file)
    attempt.unused = undefined
    // Whoever opened the old file and waits would mix it with the new file's WAL, so the lock stays.
    swapped = true
    replaced.push({ source, handle })
    try {
      syncToDisk(dirname(file))
      if (fstatSync(handle).nlink > 0) {
        throw new Error('it has another hard link')
      }
      // Its rows are in the kept copy; what is left here only says that this is no database.
      writeSync(handle, Buffer.alloc(100, 0xff), 0, 100, 0)
      ftruncateSync(handle, 100)
    } catch (error) {
      console.warn('[agent-session-journal] the replaced chat database was not emptied', error)
    }
    console.warn(
      `[agent-session-journal] damaged chat database kept as ${aside}; the rows found in it are in a new one`,
      lost
    )
  } finally {
    if (!swapped) {
      source.close()
      // Last: closing any handle of this process on the file drops SQLite's lock on it.
      if (handle !== undefined) {
        closeSync(handle)
      }
    }
  }
}

/** A file, or a folder with its names. */
function syncToDisk(path: string): void {
  const handle = openSync(path, 'r')
  try {
    fsyncSync(handle)
  } finally {
    closeSync(handle)
  }
}

/** Reads through a handle that stays open, so SQLite keeps its lock. */
function copyLocked(handle: number, target: string): void {
  const out = openSync(target, 'wx', 0o600)
  try {
    const chunk = Buffer.allocUnsafe(1024 * 1024)
    for (let at = 0, read = 0; (read = readSync(handle, chunk, 0, chunk.length, at)); at += read) {
      writeFileSync(out, chunk.subarray(0, read))
    }
    fsyncSync(out)
  } finally {
    closeSync(out)
  }
}

/** False when a damaged page stopped `run`; every other failure throws. */
function readsWhole(run: () => void): boolean {
  try {
    run()
    return true
  } catch (error) {
    if (isSqliteCorruption(error)) {
      return false
    }
    throw error
  }
}

/** Returns what the log says about the rows that are missing. */
function copyReadableRows(
  source: Database.Database,
  target: string,
  restoreMeta: (db: Database.Database) => void
): { lostRowsIn: string[]; searchStoppedIn: string[] } {
  const lostRowsIn: string[] = []
  const searchStoppedIn: string[] = []
  const copied = new Map<string, number>()
  const db = new Database(target)
  try {
    db.exec(`PRAGMA auto_vacuum = INCREMENTAL; PRAGMA journal_mode = MEMORY;
      PRAGMA synchronous = OFF; PRAGMA foreign_keys = OFF; PRAGMA cache_size = -65536`)
    source.prepare('ATTACH ? AS repaired').run(target)
    source.exec(`PRAGMA repaired.journal_mode = MEMORY; PRAGMA repaired.synchronous = OFF;
      PRAGMA repaired.cache_size = -65536; PRAGMA foreign_keys = OFF`)
    const schema = source
      .prepare('SELECT type, name, sql FROM main.sqlite_schema WHERE sql IS NOT NULL')
      .all()
      .map((row) => ({ type: String(row.type), name: String(row.name), sql: String(row.sql) }))
      .filter(({ name }) => !DERIVED.test(name) && !name.startsWith('sqlite_stat'))
    // AUTOINCREMENT positions last: copying a table's rows moves its own.
    const tables = schema
      .filter(({ type }) => type === 'table')
      .toSorted(
        (a, b) => Number(a.name === 'sqlite_sequence') - Number(b.name === 'sqlite_sequence')
      )
    for (const { name, sql } of tables) {
      db.exec(name === 'sqlite_sequence' ? 'DELETE FROM sqlite_sequence' : sql)
      const table = copyTable(source, db, name, /WITHOUT\s+ROWID\s*$/i.test(sql))
      copied.set(name, table.rows)
      if (!table.whole) {
        lostRowsIn.push(name)
      }
      if (table.searchStopped) {
        searchStoppedIn.push(name)
      }
    }
    if (lostRowsIn.includes('agent_session_store_meta')) {
      restoreMeta(db)
    }
    if (lostRowsIn.includes('agent_session_records')) {
      restoreChatRecords(source, db, !lostRowsIn.includes('agent_session_store_meta'))
    }
    if (lostRowsIn.includes('journal_chat_state')) {
      restoreChatHeads(db)
    }
    // After the rows, so no trigger runs on them and every index is built once.
    for (const { sql } of schema.filter(({ type }) => type !== 'table')) {
      db.exec(sql)
    }
    db.exec('PRAGMA analysis_limit = 400; ANALYZE main')
    db.pragma(`user_version = ${String(source.pragma('user_version', { simple: true }))}`)
  } finally {
    db.close()
  }
  syncToDisk(target)
  assertWhole(target, copied, lostRowsIn)
  return { lostRowsIn, searchStoppedIn }
}

/** Reads the new file back before it replaces anything. */
function assertWhole(target: string, copied: Map<string, number>, lostRowsIn: string[]): void {
  const db = new Database(target, { readonly: true })
  try {
    const check = db.pragma('integrity_check(1)', { simple: true })
    const orphan = db.prepare('PRAGMA foreign_key_check').get()
    // Only a table that lost rows may hold more than was copied: the ones made up for them.
    const wrong = [...copied].filter(([name, rows]) => {
      const found = Number(db.prepare(`SELECT count(*) AS n FROM ${name}`).get()?.n)
      return found < rows || (found > rows && !lostRowsIn.includes(name))
    })
    if (check !== 'ok' || orphan || wrong.length > 0) {
      throw new Error(`the new file failed its checks: ${JSON.stringify({ check, orphan, wrong })}`)
    }
  } finally {
    db.close()
  }
}

/** Best effort: past the first damaged page it only finds what the bounded search below reaches. */
function copyTable(
  source: Database.Database,
  db: Database.Database,
  name: string,
  withoutRowid: boolean
): { rows: number; whole: boolean; searchStopped: boolean } {
  const columns = db
    .prepare(`SELECT name, pk FROM pragma_table_xinfo('${name}') WHERE hidden = 0`)
    .all()
  const names = [
    ...(withoutRowid ? [] : ['rowid']),
    ...columns.map((column) => String(column.name))
  ]
  let rows = 0
  const whole = source.prepare(`INSERT INTO repaired.${name}(${names.join()})
    SELECT ${names.join()} FROM main.${name} NOT INDEXED`)
  if (readsWhole(() => (rows = Number(whole.run().changes)))) {
    return { rows, whole: true, searchStopped: false }
  }
  const insert = db.prepare(`INSERT OR IGNORE INTO ${name}(${names.join()})
    VALUES(${names.map(() => '?').join()})`)
  const keys = columns
    .filter((column) => Number(column.pk) > 0)
    .toSorted((a, b) => Number(a.pk) - Number(b.pk))
    .map((column) => String(column.name))
  const select = `SELECT ${names.map((column, index) => `${column} AS c${index}`).join()}
    FROM ${name} NOT INDEXED ${withoutRowid ? '' : 'WHERE rowid > ? AND rowid < ?'} ORDER BY `
  /** Copies up to the first unreadable page: the last rowid copied, or null when none was in the way. */
  const copyUntilDamage = (order: 'ASC' | 'DESC', low: bigint, high: bigint): bigint | null => {
    let last = order === 'ASC' ? low : high
    const by = (withoutRowid ? keys : ['rowid']).map((key) => `${key} ${order}`).join()
    const complete = readsWhole(() => {
      const range = withoutRowid ? [] : [low, high]
      for (const row of source.prepare(select + by).iterate(...range)) {
        rows += Number(insert.run(...Object.values(row)).changes)
        last = withoutRowid ? last : BigInt(String(row.c0))
      }
    })
    return complete ? null : last
  }
  db.exec('BEGIN')
  const gaps = [{ low: -1n, high: 2n ** 62n }]
  for (let probe = 0; probe < MAX_GAP_PROBES; probe++) {
    const gap = gaps.shift()
    if (!gap) {
      break
    }
    const low = copyUntilDamage('ASC', gap.low, gap.high)
    const high = low === null ? null : copyUntilDamage('DESC', low, gap.high)
    // Readable rows can lie between two damaged pages; small rowids first, where the rows are.
    if (low !== null && high !== null && !withoutRowid && high - low > 2n) {
      const near = (low + 256n) * 4n
      const middle = near * 2n < high ? near : (low + high) / 2n
      gaps.push({ low, high: middle + 1n }, { low: middle, high })
    }
  }
  db.exec('COMMIT')
  return { rows, whole: false, searchStopped: gaps.length > 0 }
}

/** An unreadable record is never deleted, so a chat whose own row was lost keeps its history here. */
function restoreChatRecords(
  source: Database.Database,
  db: Database.Database,
  knowsDeleted: boolean
): void {
  readsWhole(() =>
    source.exec(`INSERT OR IGNORE INTO repaired.agent_session_records(rowid, session_id, record_json)
      SELECT rowid, session_id, '' FROM main.agent_session_records
        INDEXED BY sqlite_autoindex_agent_session_records_1`)
  )
  // When the index is damaged too: rows that point to a chat still name it.
  for (const { name } of db
    .prepare('SELECT DISTINCT "table" AS name FROM pragma_foreign_key_check')
    .all()) {
    db.exec(`INSERT OR IGNORE INTO agent_session_records(session_id, record_json)
      SELECT session_id, '' FROM ${String(name)}`)
  }
  // Heads and history declare no such reference. A deleted chat can still have both until its clean-up
  // ends, so without every deletion mark none is added from here.
  if (knowsDeleted) {
    db.prepare(`INSERT OR IGNORE INTO agent_session_records(session_id, record_json)
      SELECT session_id, '' FROM
        (SELECT session_id FROM journal_chat_state UNION SELECT session_id FROM journal_items)
      WHERE ? || session_id NOT IN (SELECT key FROM agent_session_store_meta)`).run(
      forgottenJournalChatKey('')
    )
  }
}

/** Without its head a chat opens empty, and the clean-up of old epochs then deletes its history. */
function restoreChatHeads(db: Database.Database): void {
  db.exec(`INSERT OR IGNORE INTO journal_chat_state(session_id, workspace_id, epoch,
      last_sequence, retained_sequence, highest_fence, last_activity_at)
    SELECT item.session_id, COALESCE(CASE WHEN json_valid(record_json)
        THEN json_extract(record_json, '$.location.workspaceId') END, ''), item.epoch,
      MAX(item.last, COALESCE(MAX(event.sequence), 0)), MAX(item.last, COALESCE(MAX(event.sequence), 0)),
      item.fence, unixepoch() * 1000
    FROM (SELECT session_id, epoch, MAX(sequence) AS last, MAX(owner_fence) AS fence, MAX(rowid) AS newest
      FROM journal_items GROUP BY session_id, epoch ORDER BY newest DESC) AS item
    JOIN agent_session_records USING(session_id)
    LEFT JOIN journal_events AS event ON event.session_id = item.session_id AND event.epoch = item.epoch
    GROUP BY item.session_id, item.epoch ORDER BY item.newest DESC`)
}
