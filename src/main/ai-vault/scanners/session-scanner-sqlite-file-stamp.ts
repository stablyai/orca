import { realpathSync, statSync } from 'node:fs'

const STAMP_SETTLE_MS = 3_000

export type SqliteFileStamp = { dbIdentity: string; token: string | null }
type FileStat = { id: string; sig: string; size: bigint; settled: boolean } | 'missing' | null

function statFile(path: string, cutoff: bigint): FileStat {
  try {
    const info = statSync(path, { bigint: true, throwIfNoEntry: false })
    if (!info) {
      return 'missing'
    }
    if (!info.isFile() || info.dev === 0n || info.ino === 0n) {
      return null
    }
    return {
      id: `${info.dev}:${info.ino}`,
      sig: `${info.dev}:${info.ino}:${info.size}:${info.mtimeNs}:${info.ctimeNs}`,
      size: info.size,
      settled: info.mtimeMs < cutoff && info.ctimeMs < cutoff
    }
  } catch {
    return null
  }
}

/** Settled POSIX file stamp over a SQLite DB and its WAL/rollback journal; token is null on Windows, UNC shares, active journals, or recent writes. */
export function readSqliteFileStamp(dbPath: string): SqliteFileStamp | null {
  const cutoff = BigInt(Date.now() - STAMP_SETTLE_MS)
  const db = statFile(dbPath, cutoff)
  if (!db || db === 'missing') {
    return null
  }
  // Windows can defer write timestamps on open SQLite handles; UNC shares can skew mtimes.
  if (process.platform === 'win32' || /^[\\/]{2}/.test(dbPath)) {
    return { dbIdentity: db.id, token: null }
  }
  let targetPath: string
  try {
    // SQLite creates -wal and -journal beside the resolved target, not the symlink path.
    targetPath = realpathSync(dbPath)
  } catch {
    return { dbIdentity: db.id, token: null }
  }
  const walRaw = statFile(`${targetPath}-wal`, cutoff)
  const journal = statFile(`${targetPath}-journal`, cutoff)
  // Re-stat the main DB after checking WAL so a checkpoint between stats cannot look unchanged.
  const dbAfter = walRaw && journal === 'missing' ? statFile(dbPath, cutoff) : null
  if (!walRaw || !dbAfter || dbAfter === 'missing' || dbAfter.sig !== db.sig) {
    return { dbIdentity: db.id, token: null }
  }
  // Read-only WAL opens can leave a 0-byte -wal with no frames; treat it as absent.
  const wal = walRaw === 'missing' || walRaw.size === 0n ? 'missing' : walRaw
  const settled = db.settled && (wal === 'missing' || wal.settled)
  return {
    dbIdentity: db.id,
    token: settled ? `${db.sig}|${wal === 'missing' ? 'missing' : wal.sig}` : null
  }
}
