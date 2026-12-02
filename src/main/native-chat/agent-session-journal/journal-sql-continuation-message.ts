import type Database from '../../sqlite/sync-database'
import type { NativeChatBlock } from '../../../shared/native-chat/native-chat-types'
import type { AgentJournalRenderItem } from '../../../shared/agent-session/journal/agent-session-journal-types'
import { isInlineDataUrl } from '../../../shared/native-chat/attachments/native-chat-inline-data-url'
import { withoutNativeChatVisualDirectiveLines } from '../../../shared/native-chat/visuals/native-chat-visual-directive'
import {
  jsonBytes,
  shortenJsonStringsToFit
} from '../agent-session-wire/publication/history/json-string-shortening'
import { EXCERPT_BYTES } from './journal-sql-continuation-payload'

const MIN_PROSE_BYTES = jsonBytes({ type: 'text', text: 'a' }) + 1

/** Large rows expose one bounded block at a time. Only the envelope crosses as a JSON item. */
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
  const item: AgentJournalRenderItem = JSON.parse(shell)
  return fitHandoffMessage(item, budget, readMessageBlocks(db, prefix, id, budget))
}

function* readMessageBlocks(
  db: Database.Database,
  prefix: readonly [string, string],
  id: string,
  budget: number
): IterableIterator<NativeChatBlock> {
  const rows = db
    .prepare(`SELECT tree.id, tree.parent, tree.key, tree.path,
    CASE WHEN tree.path='$.body.blocks' AND octet_length(tree.value)<=? THEN tree.value END AS block,
    CASE WHEN tree.type='text' AND tree.key IN ('type','text','alt','url','path') THEN
      CASE WHEN octet_length(tree.atom)<=? THEN tree.atom
        WHEN tree.key='text' THEN CAST(substr(CAST(tree.atom AS BLOB),1,${EXCERPT_BYTES}) AS TEXT)
          ||char(10)||'…'||char(10)||CAST(substr(CAST(tree.atom AS BLOB),-${EXCERPT_BYTES}) AS TEXT)
      END
    END AS field
    FROM journal_items AS items CROSS JOIN json_tree(items.payload_json,'$.body.blocks') AS tree
    WHERE items.session_id=? AND items.epoch=? AND items.item_id=?
      AND (tree.path='$.body.blocks' OR tree.key IN ('type','text','alt','url','path'))`)
    .iterate(budget, budget, ...prefix, id)
  let parent: unknown
  let fields = new Map<string, string>()
  for (const row of rows) {
    if (row.path === '$.body.blocks') {
      const block = largeBlock(fields)
      if (block) {
        yield block
      }
      fields = new Map()
      parent = row.block === null ? row.id : undefined
      if (typeof row.block === 'string') {
        const intact: NativeChatBlock = JSON.parse(row.block)
        yield intact
      }
    } else if (row.parent === parent && typeof row.field === 'string') {
      fields.set(String(row.key), row.field)
    }
  }
  const last = largeBlock(fields)
  if (last) {
    yield last
  }
}

function largeBlock(fields: Map<string, string>): NativeChatBlock | null {
  const type = fields.get('type')
  const text = fields.get('text')
  if (type === 'text' && text !== undefined) {
    return { type, text }
  }
  const alt = fields.get('alt')
  const path = fields.get('path')
  const url = fields.get('url')
  return type === 'image-ref' && (alt || path || url) ? { type, alt, path, url } : null
}

export function fitHandoffMessage(
  item: AgentJournalRenderItem,
  budget: number,
  blocks?: Iterable<NativeChatBlock>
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
  let proseBytes = available
  let otherBytes = available
  let index = 0
  for (const block of blocks ?? item.body.blocks) {
    const position = index++
    if (block.type === 'text') {
      const text =
        body.role === 'assistant' ? withoutNativeChatVisualDirectiveLines(block.text) : block.text
      if (!text.trim()) {
        continue
      }
      const size = jsonBytes(block) + 1
      const fitted = size <= proseBytes ? block : shortenJsonStringsToFit(block, proseBytes - 1)
      if (fitted) {
        const bytes = fitted === block ? size : jsonBytes(fitted) + 1
        prose.push({ index: position, block: fitted, bytes })
        proseBytes -= bytes
        if (proseBytes < MIN_PROSE_BYTES) {
          break
        }
      }
    } else if (otherBytes > 1) {
      const light =
        block.type === 'image-ref' &&
        block.url &&
        isInlineDataUrl(block.url) &&
        block.url.length >= otherBytes
          ? { ...block, url: undefined }
          : block
      const bytes = jsonBytes(light) + 1
      if (bytes <= otherBytes) {
        other.push({ index: position, block: light, bytes })
        otherBytes -= bytes
      }
    }
  }
  for (const part of other) {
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
