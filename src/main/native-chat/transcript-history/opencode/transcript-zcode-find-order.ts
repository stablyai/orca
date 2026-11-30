import { statSync } from 'node:fs'
import type SyncDatabase from '../../../sqlite/sync-database'
import { zcodeTranscriptOrder } from '../../../ai-vault/scanners/zcode/session-scanner-zcode-order'
import { zcodeVisibleMessageFilter } from '../../../ai-vault/scanners/zcode/session-scanner-zcode-visibility'
import { isENOENT } from '../../../filesystem/local-file-io/filesystem-path-containment'
import { unrefTimer } from '../../../../shared/timers/unref-timer'

type Position = [rowId: number, rank: number]
type Order = {
  key: string
  rows: Position[]
  positions: Map<number, number>
}
let kept: Order | undefined
let expires: ReturnType<typeof setTimeout> | undefined

function fileVersion(path: string): string {
  try {
    const file = statSync(path)
    return `${file.dev}:${file.ino}:${file.size}:${file.mtimeMs}:${file.ctimeMs}`
  } catch (error) {
    if (isENOENT(error)) {
      return ''
    }
    throw error
  }
}

export function zcodeFindVersion(dbPath: string): string {
  return `${fileVersion(dbPath)}\0${fileVersion(`${dbPath}-wal`)}`
}

/** One ranked projection for a Find scan and its pages. Only bounded row IDs cross into each read. */
export function zcodeFindOrder(
  db: SyncDatabase,
  dbPath: string,
  sessionId: string,
  version: string
): Order {
  if (version !== zcodeFindVersion(dbPath)) {
    throw new Error('Transcript changed while reading a page')
  }
  const key = JSON.stringify([dbPath, sessionId, version])
  if (kept?.key === key) {
    return kept
  }
  const rows: Position[] = []
  const positions = new Map<number, number>()
  const sorted = zcodeTranscriptOrder(db, 'zcode', 'message', 'm', 'ASC')
  const statement = db.prepare(`WITH ordered AS (
    SELECT m.rowid AS storage_rowid, ROW_NUMBER() OVER (ORDER BY ${sorted}) AS rank
    FROM message m WHERE m.session_id=?
  )
  SELECT ordered.storage_rowid, ordered.rank FROM ordered CROSS JOIN message m
  WHERE m.rowid=ordered.storage_rowid ${zcodeVisibleMessageFilter('zcode')}
  ORDER BY ordered.rank`)
  for (const row of statement.iterate(sessionId)) {
    if (rows.length >= 250_000) {
      throw new Error('ZCode transcript order exceeds the Find read limit')
    }
    const id = Number(row.storage_rowid)
    positions.set(id, rows.length)
    rows.push([id, Number(row.rank)])
  }
  kept = { key, rows, positions }
  clearTimeout(expires)
  expires = setTimeout(() => {
    kept = undefined
  }, 60_000)
  unrefTimer(expires)
  return kept
}

export function zcodeFindPageIds(order: Order, before: number | undefined, limit: number): string {
  const end = before === undefined ? order.rows.length : order.positions.get(before)
  if (end === undefined) {
    throw new Error('Transcript pagination cursor was removed; reload the conversation')
  }
  return JSON.stringify(order.rows.slice(Math.max(0, end - limit), end))
}
