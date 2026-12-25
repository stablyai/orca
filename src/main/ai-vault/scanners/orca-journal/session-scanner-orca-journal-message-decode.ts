import type SyncDatabase from '../../../sqlite/sync-database'
import { journalRowReplyText } from '../../../../shared/agent-session/view/messages/antigravity-invented-user-turn'
import { asRecord } from '../../parsing/session-record-fields'
import { timestampIso } from '../../parsing/session-scanner-accumulator'
import type {
  DecodedSessionBlock,
  DecodedSessionMessage
} from '../../transcripts/session-decoded-message'

export function decodeStoredJournalMessage(
  db: SyncDatabase,
  hasTailTable: boolean,
  orcaSessionId: string,
  epoch: string,
  row: Record<string, unknown> | null
): DecodedSessionMessage | null {
  const raw = row?.payload_json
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
  if (
    hasTailTable &&
    body.role === 'assistant' &&
    texts.length === 1 &&
    record.itemId !== row?.no_tail_id
  ) {
    const tailRows = db
      .prepare(
        `SELECT text FROM journal_text_tail
         WHERE session_id = ? AND epoch = ? AND item_id = ? AND seq > ? ORDER BY seq ASC`
      )
      .all(orcaSessionId, epoch, record.itemId, record.revision)
    const suffix = tailRows.map((row) => String(asRecord(row)?.text ?? '')).join('')
    if (suffix) {
      texts[0] = `${texts[0]}${suffix}`
    }
  }
  const { itemId } = record
  const blocks: DecodedSessionBlock[] = texts
    .map((text) => journalRowReplyText(itemId, body.role, text))
    .filter((text) => text.length > 0)
    .map((text) => ({ kind: 'text', text }))
  return blocks.length > 0
    ? { role: body.role, blocks, timestamp: timestampIso(record.observedAt) }
    : null
}
