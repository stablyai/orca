import type Database from '../../sqlite/sync-database'

/** Last rowid examined by the one-time derived-JSON cleanup; never rescans behind it. */
export const JOURNAL_DERIVED_JSON_CLEANUP_CURSOR = 'journal.derived-json-cleanup.cursor'

// Bounded per-page work so each writer transaction stays within 5 ms and 512 KiB cleared.
const SCAN_ROWS = 512
const PAGE_ROWS = 64
const PAGE_BYTES = 512 * 1024
const PAGE_MS = 5
const PAGES_PER_TICK = 256
const PAGE = { kind: 'derived-json-cleanup' } as const

export type JournalDerivedJsonCleanup = {
  kind: 'derived-json-cleanup'
  more: boolean
}

/** One-time background pass clearing legacy redundant outline/wire JSON; stops once finished. */
export class JournalDerivedJsonCleanupPass {
  private done = false

  async tick(pages: (page: typeof PAGE, limit: number) => Promise<boolean>): Promise<void> {
    if (this.done) {
      return
    }
    this.done = !(await pages(PAGE, PAGES_PER_TICK))
  }
}

function keepsOutlineSource(root: unknown, kind: unknown, messageRole: unknown): boolean {
  if (root !== 1) {
    return false
  }
  return (
    kind === 'turn' ||
    kind === 'status' ||
    (kind === 'message' && (messageRole === 'user' || messageRole === 'assistant'))
  )
}

/**
 * Clears redundant `outline_source_json` (non-root, tool-call, diff, reasoning, etc.) and
 * `wire_json` (tool-call/diff rows derivable from `payload_json` + `output_blob`) in bounded
 * rowid pages. Reads only SQLite record headers for skipped rows so overflow payloads stay cold.
 */
export function cleanupJournalDerivedJsonPage(db: Database.Database): JournalDerivedJsonCleanup {
  const started = performance.now()
  const saved = db
    .prepare('SELECT value FROM agent_session_store_meta WHERE key=?')
    .get(JOURNAL_DERIVED_JSON_CLEANUP_CURSOR)
  const initialCursor = saved ? Number(saved.value) : 0
  let cursor = Number.isFinite(initialCursor) ? initialCursor : 0

  const headers = db
    .prepare(
      `SELECT rowid, root, kind, message_role,
        octet_length(outline_source_json) AS outline_bytes,
        octet_length(wire_json) AS wire_bytes,
        octet_length(detail_json) IS NULL AS no_detail,
        octet_length(original_stop_note_json) IS NULL AS no_stop
      FROM journal_items WHERE rowid>? ORDER BY rowid LIMIT ?`
    )
    .iterate(cursor, SCAN_ROWS)

  let clearBoth: ReturnType<Database.Database['prepare']> | undefined
  let clearOutlineOnly: ReturnType<Database.Database['prepare']> | undefined
  let clearWireOnly: ReturnType<Database.Database['prepare']> | undefined

  let scanned = 0
  let rows = 0
  let bytes = 0
  let more = false

  for (const header of headers) {
    const clearOutline =
      header.outline_bytes !== null &&
      !keepsOutlineSource(header.root, header.kind, header.message_role)
    const clearWire =
      header.wire_bytes !== null &&
      (header.kind === 'tool-call' || header.kind === 'diff') &&
      Boolean(header.no_detail) &&
      Boolean(header.no_stop)
    const clearBytes =
      (clearOutline ? Number(header.outline_bytes) : 0) +
      (clearWire ? Number(header.wire_bytes) : 0)

    if (
      rows >= PAGE_ROWS ||
      (rows > 0 && bytes + clearBytes > PAGE_BYTES) ||
      (scanned > 0 && performance.now() - started >= PAGE_MS)
    ) {
      more = true
      break
    }

    scanned++
    cursor = Number(header.rowid)
    if (!clearOutline && !clearWire) {
      continue
    }

    rows++
    bytes += clearBytes
    if (clearOutline && clearWire) {
      clearBoth ??= db.prepare(
        'UPDATE journal_items SET outline_source_json=NULL, wire_version=NULL, wire_bytes=NULL, wire_json=NULL WHERE rowid=?'
      )
      clearBoth.run(cursor)
    } else if (clearOutline) {
      clearOutlineOnly ??= db.prepare(
        'UPDATE journal_items SET outline_source_json=NULL WHERE rowid=?'
      )
      clearOutlineOnly.run(cursor)
    } else {
      clearWireOnly ??= db.prepare(
        'UPDATE journal_items SET wire_version=NULL, wire_bytes=NULL, wire_json=NULL WHERE rowid=?'
      )
      clearWireOnly.run(cursor)
    }
  }

  more ||= scanned === SCAN_ROWS
  if (cursor !== initialCursor) {
    db.prepare(
      `INSERT INTO agent_session_store_meta(key,value) VALUES(?,?)
      ON CONFLICT(key) DO UPDATE SET value=excluded.value`
    ).run(JOURNAL_DERIVED_JSON_CLEANUP_CURSOR, String(cursor))
  }
  return { kind: 'derived-json-cleanup', more }
}
