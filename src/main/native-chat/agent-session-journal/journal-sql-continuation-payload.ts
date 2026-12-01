import type { AgentJournalRenderItem } from '../../../shared/agent-session/journal/agent-session-journal-types'

// Rows under this size carry their whole text; a larger tool output or patch streams in byte chunks.
export const CONTINUED_ROW_BYTES = 64 * 1024
export const CONTINUED_TEXT_BYTES = 32 * 1024
// Byte slices pass NUL; a character cut at either edge only blurs the summary's excerpt.
export const EXCERPT_BYTES = 8 * 1024

const EXPORT_CONTINUED_BRANCHES = (['output', 'patch'] as const)
  .map(
    (field) => `WHEN octet_length(${field})>${CONTINUED_TEXT_BYTES}
      THEN json_set(p,'$.body.${field}.head',
        CAST(substr(CAST(${field} AS BLOB),1,${EXCERPT_BYTES}) AS TEXT)||char(10)||'…'||char(10)||
          CAST(substr(CAST(${field} AS BLOB),-${EXCERPT_BYTES}) AS TEXT),
        '$.body.${field}.continued',octet_length(${field}))`
  )
  .join(' ')

const CLIP_MESSAGE_BLOCKS = `WHEN json_extract(p,'$.body.kind')='message'
    AND json_type(p,'$.body.blocks')='array'
    AND EXISTS(SELECT 1 FROM json_each(p,'$.body.blocks')
      WHERE json_type(value,'$.text')='text' AND octet_length(json_extract(value,'$.text'))>${CONTINUED_TEXT_BYTES})
  THEN (SELECT json_set(p,'$.body.blocks',coalesce(json_group_array(json(block)),json('[]')))
    FROM (SELECT CASE
      WHEN json_type(value,'$.text')='text' AND octet_length(json_extract(value,'$.text'))>${CONTINUED_TEXT_BYTES}
      THEN json_set(value,'$.text',
        CAST(substr(CAST(json_extract(value,'$.text') AS BLOB),1,${EXCERPT_BYTES}) AS TEXT)||char(10)||'…'||char(10)||
          CAST(substr(CAST(json_extract(value,'$.text') AS BLOB),-${EXCERPT_BYTES}) AS TEXT))
      ELSE json(value)
    END AS block
    FROM json_each(p,'$.body.blocks')
    ORDER BY CAST(key AS INTEGER)))`

/**
 * Built in SQLite, so neither the reader nor main holds a large text: a continued field keeps only
 * its start and end as an excerpt for the short hand-off summary, and is marked continued. The
 * subquery isn't flattened, so each text is extracted once.
 */
const exportPayloadSql = (clipMessageBlocks: boolean): string =>
  `CASE WHEN octet_length(payload_json)<=${CONTINUED_ROW_BYTES} THEN payload_json
  ELSE (SELECT CASE ${EXPORT_CONTINUED_BRANCHES}${clipMessageBlocks ? ` ${CLIP_MESSAGE_BLOCKS}` : ''} ELSE p END
    FROM (SELECT payload_json AS p,
      json_extract(payload_json,'$.body.output.head') AS output,
      json_extract(payload_json,'$.body.patch.head') AS patch LIMIT 1)) END`

export const EXPORT_PAYLOAD = exportPayloadSql(false)
export const EXPORT_BOUNDED_PAYLOAD = exportPayloadSql(true)
export const MESSAGE_CLIPPED_SQL = `CASE WHEN octet_length(payload_json)>${CONTINUED_ROW_BYTES}
  AND json_extract(payload_json,'$.body.kind')='message'
  AND json_type(payload_json,'$.body.blocks')='array'
  AND EXISTS(SELECT 1 FROM json_each(payload_json,'$.body.blocks')
    WHERE json_type(value,'$.text')='text' AND octet_length(json_extract(value,'$.text'))>${CONTINUED_TEXT_BYTES})
  THEN 1 ELSE 0 END`

export function fitOversizedMessageToBudget(
  item: AgentJournalRenderItem,
  maxBytes: number
): boolean {
  if (item.body.kind !== 'message' || item.body.blocks.length === 0 || maxBytes <= 0) {
    return false
  }
  const kept: typeof item.body.blocks = []
  let used = Buffer.byteLength(
    JSON.stringify({ ...item, body: { ...item.body, blocks: [] } }),
    'utf8'
  )
  let changed = false
  for (const block of item.body.blocks) {
    const size = Buffer.byteLength(JSON.stringify(block), 'utf8') + 1
    if (used + size <= maxBytes) {
      kept.push(block)
      used += size
      continue
    }
    changed = true
    if (kept.length === 0 && 'text' in block && typeof block.text === 'string') {
      const allowance = Math.max(256, maxBytes - used - 64)
      const buf = Buffer.from(block.text, 'utf8')
      const half = Math.max(64, Math.floor(allowance / 2))
      const excerpt =
        buf.length > allowance
          ? `${buf.subarray(0, half).toString('utf8')}\n…\n${buf.subarray(-half).toString('utf8')}`
          : block.text
      kept.push({ ...block, text: excerpt })
    }
    break
  }
  if (changed) {
    item.body = { ...item.body, blocks: kept }
  }
  return changed
}
