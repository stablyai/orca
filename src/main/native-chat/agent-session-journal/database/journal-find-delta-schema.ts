import type Database from '../../../sqlite/sync-database'
import type { AgentJournalRenderItem } from '../../../../shared/agent-session/journal/agent-session-journal-types'

const DELTAS_SCHEMA = `
CREATE TABLE IF NOT EXISTS journal_find_deltas (
  session_id TEXT NOT NULL, epoch TEXT NOT NULL, item_id TEXT NOT NULL,
  rev INTEGER NOT NULL, prev_rev INTEGER NOT NULL, delta TEXT NOT NULL,
  PRIMARY KEY(session_id, epoch, item_id, rev)
) WITHOUT ROWID;
CREATE TRIGGER IF NOT EXISTS journal_find_deltas_removed AFTER DELETE ON journal_items
BEGIN DELETE FROM journal_find_deltas WHERE session_id=OLD.session_id AND epoch=OLD.epoch AND item_id=OLD.item_id; END;`

const present = {
  deltas: new WeakSet<Database.Database>(),
  index: new WeakSet<Database.Database>(),
  tail: new WeakSet<Database.Database>()
}
const writerCache = new WeakMap<
  Database.Database,
  Map<string, { rev: number; text: string; skeleton: string }>
>()

export function ensureJournalFindDeltaSchema(db: Database.Database): void {
  db.exec(DELTAS_SCHEMA)
  present.deltas.add(db)
}

function has(db: Database.Database, set: WeakSet<Database.Database>, type: string, name: string) {
  if (set.has(db)) {
    return true
  }
  const ok =
    db.prepare('SELECT 1 FROM sqlite_schema WHERE type=? AND name=?').get(type, name) !== undefined
  if (ok) {
    set.add(db)
  }
  return ok
}

export const hasJournalSearchablePositionIndex = (db: Database.Database): boolean =>
  has(db, present.index, 'index', 'journal_items_searchable_position')
const hasDeltas = (db: Database.Database) => has(db, present.deltas, 'table', 'journal_find_deltas')
const hasTail = (db: Database.Database) => has(db, present.tail, 'table', 'journal_text_tail')

function singleTextOf(item: AgentJournalRenderItem) {
  const { body } = item
  if (
    body.kind !== 'message' ||
    (body.role !== 'user' && body.role !== 'assistant') ||
    body.blocks.length !== 1 ||
    body.blocks[0].type !== 'text' ||
    typeof body.blocks[0].text !== 'string'
  ) {
    return null
  }
  return {
    text: body.blocks[0].text,
    skeleton: `${body.role}:${item.sequence}:${item.sequenceIndex ?? 0}:${body.metadata ? JSON.stringify(body.metadata) : ''}`
  }
}

/** Records append-only single-text deltas so Find refreshes read O(delta) bytes without full hydration. */
export function recordJournalFindTextDelta(
  db: Database.Database,
  { sessionId, epoch }: { sessionId: string; epoch: string },
  next: AgentJournalRenderItem,
  previous?: AgentJournalRenderItem,
  hidden = false
): void {
  if (!hasDeltas(db)) {
    return
  }
  const key = `${sessionId}\0${epoch}\0${next.itemId}`
  const nextText = hidden ? null : singleTextOf(next)
  const del = () =>
    db
      .prepare('DELETE FROM journal_find_deltas WHERE session_id=? AND epoch=? AND item_id=?')
      .run(sessionId, epoch, next.itemId)
  const cache = writerCache.get(db)
  if (!nextText) {
    cache?.delete(key)
    del()
    return
  }
  const prevInfo = previous ? singleTextOf(previous) : null
  const prev = previous && prevInfo ? { rev: previous.revision, ...prevInfo } : cache?.get(key)
  if (
    prev &&
    next.revision > prev.rev &&
    prev.skeleton === nextText.skeleton &&
    nextText.text.startsWith(prev.text)
  ) {
    db.prepare(
      'INSERT OR REPLACE INTO journal_find_deltas(session_id,epoch,item_id,rev,prev_rev,delta) VALUES(?,?,?,?,?,?)'
    ).run(
      sessionId,
      epoch,
      next.itemId,
      next.revision,
      prev.rev,
      nextText.text.slice(prev.text.length)
    )
  } else if (prev || previous !== undefined) {
    del()
  }
  const map = cache ?? new Map<string, { rev: number; text: string; skeleton: string }>()
  if (!cache) {
    writerCache.set(db, map)
  }
  map.delete(key)
  map.set(key, { rev: next.revision, ...nextText })
  if (map.size > 16) {
    map.delete(map.keys().next().value!)
  }
}

export function currentJournalTailFoldedChars(
  db: Database.Database,
  prefix: readonly [string, string],
  itemId: string
): number | null {
  if (!hasTail(db)) {
    return null
  }
  const row = db
    .prepare(
      'SELECT folded_chars FROM journal_text_tail WHERE session_id=? AND epoch=? AND item_id=? ORDER BY seq DESC LIMIT 1'
    )
    .get(...prefix, itemId)
  return row ? Number(row.folded_chars) : null
}

/** Reads contiguous text appended after `afterRevision` from either `journal_text_tail` or `journal_find_deltas`. */
export function readJournalFindTextDelta(
  db: Database.Database,
  prefix: readonly [string, string],
  itemId: string,
  afterRevision: number,
  expectedRevision: number,
  expectedFoldedChars: number | null
): string | null {
  if (hasTail(db)) {
    const rows = db
      .prepare(
        'SELECT seq, text, folded_chars FROM journal_text_tail WHERE session_id=? AND epoch=? AND item_id=? AND seq>? ORDER BY seq'
      )
      .all(...prefix, itemId, afterRevision)
    if (
      rows.length > 0 &&
      Number(rows.at(-1)!.seq) === expectedRevision &&
      (expectedFoldedChars === null || Number(rows[0]!.folded_chars) === expectedFoldedChars)
    ) {
      return rows.map((row) => String(row.text)).join('')
    }
  }
  if (!hasDeltas(db)) {
    return null
  }
  const rows = db
    .prepare(
      'SELECT rev, prev_rev, delta FROM journal_find_deltas WHERE session_id=? AND epoch=? AND item_id=? AND rev>? ORDER BY rev'
    )
    .all(...prefix, itemId, afterRevision)
  let cursor = afterRevision
  let delta = ''
  for (const row of rows) {
    if (Number(row.prev_rev) !== cursor) {
      return null
    }
    cursor = Number(row.rev)
    delta += String(row.delta)
  }
  return rows.length > 0 && cursor === expectedRevision ? delta : null
}
