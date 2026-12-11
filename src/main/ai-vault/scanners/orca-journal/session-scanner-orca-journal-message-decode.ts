import type SyncDatabase from '../../../sqlite/sync-database'
import { asRecord } from '../../parsing/session-record-fields'
import { timestampIso } from '../../parsing/session-scanner-accumulator'
import type {
  DecodedSessionBlock,
  DecodedSessionMessage
} from '../../transcripts/session-decoded-message'

type JournalTextTailEntry = { seq: number; text: string }

export type JournalTextTailLoader = () => Map<string, JournalTextTailEntry[]>

/** Lazily loads all journal_text_tail rows for a session epoch in one query instead of N+1 per message. */
export function createJournalTextTailLoader(
  db: SyncDatabase,
  hasTailTable: boolean,
  orcaSessionId: string,
  epoch: string
): JournalTextTailLoader {
  let loaded: Map<string, JournalTextTailEntry[]> | null = null
  return () => {
    if (loaded) {
      return loaded
    }
    loaded = new Map()
    if (!hasTailTable) {
      return loaded
    }
    const rows = db
      .prepare(
        `SELECT item_id, seq, text FROM journal_text_tail
         WHERE session_id = ? AND epoch = ? ORDER BY item_id ASC, seq ASC`
      )
      .all(orcaSessionId, epoch)
    for (const raw of rows) {
      const row = asRecord(raw)
      if (!row || typeof row.item_id !== 'string' || typeof row.seq !== 'number') {
        continue
      }
      const entry = { seq: row.seq, text: String(row.text ?? '') }
      const list = loaded.get(row.item_id)
      if (list) {
        list.push(entry)
      } else {
        loaded.set(row.item_id, [entry])
      }
    }
    return loaded
  }
}

export function decodeStoredJournalMessage(
  loadTextTails: JournalTextTailLoader,
  raw: unknown
): DecodedSessionMessage | null {
  if (typeof raw !== 'string') {
    return null
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return null
  }
  const record = asRecord(parsed)
  const body = record ? asRecord(record.body) : null
  if (
    !record ||
    !body ||
    typeof record.itemId !== 'string' ||
    typeof record.revision !== 'number' ||
    typeof record.observedAt !== 'number' ||
    body.kind !== 'message' ||
    (body.role !== 'user' && body.role !== 'assistant') ||
    !Array.isArray(body.blocks)
  ) {
    return null
  }
  const texts: string[] = []
  for (const entry of body.blocks) {
    const block = asRecord(entry)
    if (block?.type === 'text' && typeof block.text === 'string') {
      texts.push(block.text)
    }
  }
  if (body.role === 'assistant' && texts.length === 1) {
    const entries = loadTextTails().get(record.itemId)
    if (entries) {
      let suffix = ''
      for (const entry of entries) {
        if (entry.seq > record.revision) {
          suffix += entry.text
        }
      }
      if (suffix) {
        texts[0] = `${texts[0]}${suffix}`
      }
    }
  }
  const blocks: DecodedSessionBlock[] = texts
    .filter((text) => text.length > 0)
    .map((text) => ({ kind: 'text', text }))
  return blocks.length > 0
    ? { role: body.role, blocks, timestamp: timestampIso(record.observedAt) }
    : null
}
