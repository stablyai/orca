import type Database from '../../../sqlite/sync-database'
import type {
  NativeChatBlock,
  NativeChatTextBlock
} from '../../../../shared/native-chat/native-chat-types'
import { hasReachedAppVersion } from '../../../../shared/app-lifecycle/identity/app-version'
import type { AgentJournalRenderItem } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { isInlineDataUrl } from '../../../../shared/native-chat/attachments/native-chat-inline-data-url'
import { withoutNativeChatVisualDirectiveLines } from '../../../../shared/native-chat/visuals/native-chat-visual-directive'
import {
  sliceAtCodeUnitLimit,
  sliceTailAtCodeUnitLimit
} from '../../../../shared/text/surrogate-safe-text-slice'
import { jsonBytes } from '../../agent-session-wire/publication/history/json-string-shortening'
import {
  CONTINUED_ROW_BYTES,
  CONTINUED_TEXT_BYTES,
  EXCERPT_BYTES
} from '../journal-sql-continuation-payload'

const MIN_PROSE_BYTES = jsonBytes({ type: 'text', text: 'a' }) + 1
const MIN_EXCERPT_BYTES = MIN_PROSE_BYTES + 16
const TEXT_WHITESPACE =
  '\t\n\v\f\r \u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000\ufeff'

const INLINE_IMAGE = `type='image-ref' AND lower(substr(ltrim(url),1,5))='data:'`

function usefulBlocksSql(db: Database.Database): string {
  const version = String(db.prepare('SELECT sqlite_version() AS version').get()?.version)
  // jsonb_each avoids re-serializing large blocks but needs SQLite 3.51; Bun on macOS uses the system's copy.
  const each = hasReachedAppVersion(version, '3.51.0') ? 'jsonb_each' : 'json_each'
  return `SELECT block, binary_block, type, prose, url, (${INLINE_IMAGE}) AS inline_image
  FROM (SELECT json(tree.value) AS block, tree.value AS binary_block,
    json_extract(tree.value,'$.type') AS type,
    json_extract(tree.value,'$.text') AS prose,
    json_extract(tree.value,'$.url') AS url
  FROM journal_items AS items CROSS JOIN ${each}(items.payload_json,'$.body.blocks') AS tree
  WHERE items.session_id=? AND items.epoch=? AND items.item_id=?
    AND tree.type='object')
  WHERE type<>'text' OR trim(prose,?)<>''`
}

export function excerptLargeHandoffProse(item: AgentJournalRenderItem, bytes: number): boolean {
  if (bytes <= CONTINUED_ROW_BYTES || item.body.kind !== 'message') {
    return false
  }
  let changed = false
  item.body.blocks = item.body.blocks.map((block) => {
    if (block.type !== 'text' || Buffer.byteLength(block.text) <= CONTINUED_TEXT_BYTES) {
      return block
    }
    const allowance = jsonBytes({ ...block, text: '' }) + 2 * EXCERPT_BYTES + 8
    const excerpt = excerptProse(block, allowance)
    changed ||= excerpt !== null
    return excerpt?.block ?? block
  })
  return changed
}

/** Only size metadata and budgeted block values cross SQLite's JS binding. */
export function readLargeHandoffMessage(
  db: Database.Database,
  prefix: readonly [string, string],
  id: string,
  budget: number
): AgentJournalRenderItem | null {
  const shell = db
    .prepare(`WITH envelope AS MATERIALIZED (
    SELECT json_remove(payload_json,'$.body.blocks') AS shell
    FROM journal_items WHERE session_id=? AND epoch=? AND item_id=?
  ) SELECT shell FROM envelope WHERE octet_length(shell)<=?`)
    .get(...prefix, id, budget)?.shell
  if (typeof shell !== 'string') {
    return null
  }
  const usefulBlocks = usefulBlocksSql(db)
  const stats = db
    .prepare(`SELECT count(*) FILTER (WHERE type='text') AS count,
      sum(octet_length(block)+1) FILTER (WHERE type='text') AS bytes,
      count(*) FILTER (WHERE type NOT IN ('text','image-ref')) AS evidence,
      sum(octet_length(block)+1) FILTER (WHERE type NOT IN ('text','image-ref')) AS evidence_bytes,
      count(*) FILTER (WHERE type='image-ref') AS images,
      sum(CASE WHEN inline_image THEN coalesce(octet_length(json_extract(binary_block,'$.alt')),0) +
        coalesce(octet_length(json_extract(binary_block,'$.path')),0) + 32
        ELSE octet_length(block)+1 END) FILTER (WHERE type='image-ref') AS image_bytes
    FROM (${usefulBlocks})`)
    .get(...prefix, id, TEXT_WHITESPACE)
  const room = Math.max(0, budget - Buffer.byteLength(shell) - 12)
  const count = Number(stats?.count ?? 0)
  const split = Number(stats?.bytes ?? 0) > room
  const blockBudget = split ? Math.max(MIN_EXCERPT_BYTES, Math.floor(room / count)) : room
  const evidenceBudget =
    Number(stats?.evidence_bytes ?? 0) > room ? Math.floor(room / Number(stats?.evidence)) : room
  const imageBudget =
    Number(stats?.image_bytes ?? 0) > room ? Math.floor(room / Number(stats?.images)) : room
  const item: AgentJournalRenderItem = JSON.parse(shell)
  return fitHandoffMessage(item, budget, {
    blocks: readMessageBlocks(
      db,
      usefulBlocks,
      prefix,
      id,
      blockBudget,
      evidenceBudget,
      imageBudget
    ),
    count,
    split
  })
}

function* readMessageBlocks(
  db: Database.Database,
  usefulBlocks: string,
  prefix: readonly [string, string],
  id: string,
  blockBudget: number,
  evidenceBudget: number,
  imageBudget: number
): IterableIterator<NativeChatBlock> {
  const excerpt = Math.min(EXCERPT_BYTES, Math.max(0, Math.floor((blockBudget - 8) / 2)))
  const rows = db
    .prepare(`SELECT intact,
      CASE WHEN intact IS NULL AND type='text' THEN
        CASE WHEN octet_length(prose)<=? THEN prose
          ELSE CAST(substr(CAST(prose AS BLOB),1,?) AS TEXT)||char(10)||'…'||char(10)
            ||CAST(substr(CAST(prose AS BLOB),?,?) AS TEXT) END
      END AS text,
      CASE WHEN intact IS NULL AND type='image-ref' AND octet_length(alt)<=? THEN alt END AS alt,
      CASE WHEN intact IS NULL AND type='image-ref' AND octet_length(path)<=? THEN path END AS path,
      CASE WHEN intact IS NULL AND type='image-ref' AND NOT inline_image
        AND octet_length(url)<=? THEN url END AS url
    FROM (SELECT CASE WHEN inline_image IS NOT TRUE
      AND octet_length(block)<=CASE type WHEN 'image-ref' THEN ? WHEN 'text' THEN ? ELSE ? END
      THEN block END AS intact,
      type, trim(prose,?) AS prose, url, inline_image,
      json_extract(binary_block,'$.alt') AS alt, json_extract(binary_block,'$.path') AS path
      FROM (${usefulBlocks}) LIMIT -1 OFFSET 0)`)
    .iterate(
      blockBudget,
      excerpt,
      -excerpt,
      excerpt,
      imageBudget,
      imageBudget,
      imageBudget,
      imageBudget,
      blockBudget,
      evidenceBudget,
      TEXT_WHITESPACE,
      ...prefix,
      id,
      TEXT_WHITESPACE
    )
  for (const row of rows) {
    const { intact, text, alt, path, url } = row
    if (typeof intact === 'string') {
      const block: NativeChatBlock = JSON.parse(intact)
      yield block
    } else if (typeof text === 'string') {
      yield { type: 'text', text }
    } else if (typeof alt === 'string' || typeof path === 'string' || typeof url === 'string') {
      yield {
        type: 'image-ref',
        alt: typeof alt === 'string' ? alt : undefined,
        path: typeof path === 'string' ? path : undefined,
        url: typeof url === 'string' ? url : undefined
      }
    }
  }
}

export function fitHandoffMessage(
  item: AgentJournalRenderItem,
  budget: number,
  source?: { blocks: Iterable<NativeChatBlock>; count: number; split: boolean }
): AgentJournalRenderItem | null {
  if (item.body.kind !== 'message') {
    return null
  }
  const body = { ...item.body, blocks: new Array<NativeChatBlock>() }
  const shell = { ...item, body }
  const available = budget - jsonBytes(shell) + 1
  if (available <= 0) {
    return null
  }
  const prose: { index: number; block: NativeChatBlock; bytes: number }[] = []
  const other: typeof prose = []
  const images: typeof prose = []
  let proseBytes = available
  let otherBytes = available
  let imageBytes = available
  let index = 0
  const measured = source ? null : measureProse(item.body.blocks, body.role)
  let pending = source?.count ?? measured?.count ?? 0
  const split = source?.split ?? (measured?.bytes ?? 0) > available
  for (const block of source?.blocks ?? item.body.blocks) {
    const position = index++
    const left = pending
    if (block.type === 'text') {
      const size = measured?.lengths.get(position) ?? proseBytesFor(block, body.role)
      if (size === 0) {
        continue
      }
      pending--
      const shares = Math.max(1, Math.min(left, Math.floor(proseBytes / MIN_EXCERPT_BYTES)))
      const allowance = split ? Math.floor(proseBytes / shares) : proseBytes
      const fitted = size <= allowance ? { block, bytes: size } : excerptProse(block, allowance)
      if (fitted) {
        prose.push({ index: position, ...fitted })
        proseBytes -= fitted.bytes
        if (proseBytes < MIN_PROSE_BYTES) {
          break
        }
      }
    } else {
      const image = block.type === 'image-ref'
      const remaining = image ? imageBytes : otherBytes
      if (remaining <= 1) {
        continue
      }
      const light =
        image && block.url && isInlineDataUrl(block.url) && block.url.length >= remaining
          ? { ...block, url: undefined }
          : block
      const bytes = jsonBytes(light) + 1
      if (bytes <= remaining) {
        const selected = image ? images : other
        selected.push({ index: position, block: light, bytes })
        imageBytes -= image ? bytes : 0
        otherBytes -= image ? 0 : bytes
      }
    }
  }
  for (const part of [...other, ...images]) {
    const block = part.block
    if (
      part.bytes > proseBytes &&
      block.type === 'image-ref' &&
      block.url &&
      isInlineDataUrl(block.url)
    ) {
      const light = { ...block, url: undefined }
      part.block = light
      part.bytes = jsonBytes(light) + 1
    }
    if (part.bytes <= proseBytes) {
      prose.push(part)
      proseBytes -= part.bytes
    }
  }
  body.blocks = prose.sort((a, b) => a.index - b.index).map((part) => part.block)
  return body.blocks.length > 0 ? shell : null
}

function measureProse(blocks: NativeChatBlock[], role: string) {
  const lengths = new Map<number, number>()
  let bytes = 0
  let count = 0
  for (const [index, block] of blocks.entries()) {
    if (block.type === 'text') {
      const size = proseBytesFor(block, role)
      lengths.set(index, size)
      bytes += size
      count += Number(size > 0)
    }
  }
  return { lengths, bytes, count }
}

function proseBytesFor(block: NativeChatTextBlock, role: string): number {
  const text = role === 'assistant' ? withoutNativeChatVisualDirectiveLines(block.text) : block.text
  return text.trim() ? jsonBytes(block) + 1 : 0
}

function excerptProse(
  block: NativeChatTextBlock,
  budget: number
): { block: NativeChatTextBlock; bytes: number } | null {
  let best: { block: NativeChatTextBlock; bytes: number } | null = null
  let low = 2
  let high = Math.min(block.text.length - 1, budget)
  while (low <= high) {
    const size = Math.floor((low + high) / 2)
    const head = sliceAtCodeUnitLimit(block.text, Math.ceil(size / 2))
    const tail = sliceTailAtCodeUnitLimit(block.text, Math.floor(size / 2))
    const clipped = { ...block, text: `${head}\n…\n${tail}` }
    const bytes = jsonBytes(clipped) + 1
    if (bytes > budget) {
      high = size - 1
    } else {
      best = { block: clipped, bytes }
      low = size + 1
    }
  }
  return best
}
