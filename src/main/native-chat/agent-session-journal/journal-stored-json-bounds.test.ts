import { createHash } from 'node:crypto'
import { afterEach, expect, it } from 'vitest'
import type Database from '../../sqlite/sync-database'
import type { AgentJournalRenderItem } from '../../../shared/agent-session/journal/agent-session-journal-types'
import { boundedStoredJsonSql, shortenedJsonSql } from './journal-stored-json-bounds'
import { journalDomainClientFormColumns } from './journal-domain-item-presentation'
import { ITEMS_BY_KIND_PAYLOAD_SQL } from './journal-items-by-kind-page'
import {
  JOURNAL_PREVIEW_ITEM_MAX_BYTES,
  projectJournalPreviewRow
} from './journal-preview-item-projection'
import { JOURNAL_READER_REPLY_BYTE_LIMIT } from './journal-sql-reader-reply-limit'
import { readJournalDomainItems } from './journal-sql-item-reads'
import {
  PREVIEW_TARGET,
  insertPreviewRow,
  previewJournalDatabase
} from './journal-preview-rows.test-support'

const databases: Database.Database[] = []
afterEach(() => {
  for (const db of databases.splice(0)) {
    db.close()
  }
})

function sha256(text: string): string {
  return createHash('sha256').update(text).digest('hex')
}

it('builds the SQL every full read already runs, byte for byte, when no cut option is set', () => {
  expect(boundedStoredJsonSql('payload_json', 'payload_json')).toBe(
    `CASE WHEN octet_length(payload_json)<=67108864 THEN payload_json END AS payload_json,
    octet_length(payload_json) AS payload_json_bytes`
  )
  // Hashes of each call site's text as main built it before cut options existed.
  expect({
    'items-by-kind full': sha256(ITEMS_BY_KIND_PAYLOAD_SQL),
    'acp-history-items': sha256(
      boundedStoredJsonSql('payload_json', 'payload_json', { shortenColumn: 'payload_json' })
    ),
    'publication-read': sha256(
      boundedStoredJsonSql('item.payload_json', 'payload_json', {
        shortenColumn: 'item.payload_json'
      })
    ),
    'item-detail': sha256(
      boundedStoredJsonSql('DETAIL', 'detail_json', {
        bytes: 'DETAIL_BYTES',
        shortenColumn: 'payload_json'
      })
    ),
    'client form': sha256(journalDomainClientFormColumns('item')),
    shortened: sha256(shortenedJsonSql('j')),
    'operation-window': sha256(shortenedJsonSql('j', JOURNAL_READER_REPLY_BYTE_LIMIT))
  }).toEqual({
    'items-by-kind full': 'd112ab293a276dad1706b8818486cd63551dc91b739d21e9777a1227964dcd95',
    'acp-history-items': '8618035144b4a1d16351458c44b10b624ca00505e3f615a1f078a3335fd8ca2f',
    'publication-read': '42ecac7856244beba845565f98e402bd68bba828c76ff5f58cb90a1d5f2ab5f1',
    'item-detail': '6212c37deb486e981b0a8d9c1475a9e963a561749234318b8900f28c2d3096ea',
    'client form': '81665dcf4e862feb010971931b11c87f34124c997bcd66017d8a8ae531aae6db',
    shortened: 'b302bcbb913b68c2529ad32fc2c8a28d5f391f11f3117a4b165f8c2593e7bb5e',
    'operation-window': 'ecb05dbda139f59f1983d9fc9dbcf3d713cbfaaf1de927517c012bdb4d2bb7fa'
  })
})

const MAX = JOURNAL_PREVIEW_ITEM_MAX_BYTES
const LIMIT = JOURNAL_READER_REPLY_BYTE_LIMIT
const KEPT_HEAD = 16_384

function toolItem(itemId: string, head: string, input: unknown): AgentJournalRenderItem {
  return {
    itemId,
    revision: 1,
    sequence: 1,
    observedAt: 1,
    body: {
      kind: 'tool-call',
      name: 'shell',
      input,
      state: 'running',
      output: { head, byteLength: head.length * 2, digest: 'sha-out', truncated: false }
    }
  }
}

/** A running tool call whose stored JSON is exactly `bytes` long, padded through its input. */
function toolOfBytes(itemId: string, bytes: number, head: string): AgentJournalRenderItem {
  const bare = JSON.stringify(toolItem(itemId, head, '')).length
  return toolItem(itemId, head, 'i'.repeat(bytes - bare))
}

/** A diff whose stored JSON is exactly `bytes` long, padded through its path. */
function diffOfBytes(itemId: string, bytes: number, head: string): AgentJournalRenderItem {
  const diff = (path: string): AgentJournalRenderItem => ({
    itemId,
    revision: 1,
    sequence: 1,
    observedAt: 1,
    body: {
      kind: 'diff',
      path,
      patch: { head, byteLength: head.length, digest: 'sha-patch', truncated: false }
    }
  })
  return diff('p'.repeat(bytes - JSON.stringify(diff('')).length))
}

/** The row as SQL cuts it: its head kept to 16,384 characters and marked truncated. */
function cutHead(
  row: AgentJournalRenderItem,
  kept = (head: string) => head.slice(0, KEPT_HEAD)
): AgentJournalRenderItem {
  const { body } = row
  if (body.kind === 'tool-call' && body.output) {
    const output = { ...body.output, head: kept(body.output.head), truncated: true }
    return { ...row, body: { ...body, output } }
  }
  if (body.kind === 'diff') {
    const patch = { ...body.patch, head: kept(body.patch.head), truncated: true }
    return { ...row, body: { ...body, patch } }
  }
  throw new Error(`no head to cut on a ${body.kind} row`)
}

function previewPage(db: Database.Database, kinds: ['tool-call'] | ['diff'] | ['message']) {
  const page = readJournalDomainItems(db, PREVIEW_TARGET, {
    kind: 'items-by-kind',
    kinds,
    afterOrdinal: -1,
    limit: 10,
    outputs: 'preview'
  })
  if (page.kind !== 'items-by-kind') {
    throw new Error('expected items-by-kind')
  }
  return new Map(page.items.map((item) => [item.itemId, item]))
}

// A row of 98,305 B fits the ceiling once SQL cuts even one character of its head and marks it
// truncated, so a row SQL left as stored comes back as a skeleton and a cut one comes back whole.
it('cuts a preview row only past the item ceiling, and only a head longer than the kept prefix', () => {
  const db = previewJournalDatabase()
  databases.push(db)
  const head = 'h'.repeat(20_000)
  const rows = {
    below: toolOfBytes('below', MAX - 1, head),
    at: toolOfBytes('at', MAX, head),
    above: toolOfBytes('above', MAX + 1, head),
    'kept prefix': toolOfBytes('kept prefix', MAX + 1, 'h'.repeat(KEPT_HEAD)),
    'past prefix': toolOfBytes('past prefix', MAX + 1, 'h'.repeat(KEPT_HEAD + 1)),
    'long patch': diffOfBytes('long patch', MAX + 1, head),
    'short patch': diffOfBytes('short patch', MAX + 1, 'h'.repeat(KEPT_HEAD))
  }
  for (const item of Object.values(rows)) {
    insertPreviewRow(db, item)
  }
  const tools = previewPage(db, ['tool-call'])
  const diffs = previewPage(db, ['diff'])
  expect(tools.get('below')).toEqual(rows.below)
  expect(tools.get('at')).toEqual(rows.at)
  expect(tools.get('above')).toEqual(cutHead(rows.above))
  expect(tools.get('past prefix')).toEqual(cutHead(rows['past prefix']))
  expect(diffs.get('long patch')).toEqual(cutHead(rows['long patch']))
  // A head no longer than the kept prefix is left as stored, `truncated: false` included.
  const asStored: [AgentJournalRenderItem | undefined, AgentJournalRenderItem][] = [
    [tools.get('kept prefix'), rows['kept prefix']],
    [diffs.get('short patch'), rows['short patch']]
  ]
  for (const [preview, row] of asStored) {
    expect(preview?.shortened).toBe(true)
    expect(preview).toEqual(projectJournalPreviewRow(JSON.stringify(row)).item)
  }
})

// SQLite's `length` and `substr` stop at a NUL, so such a head must still be cut, to its NUL.
it('cuts a preview head holding a NUL within the kept prefix', () => {
  const db = previewJournalDatabase()
  databases.push(db)
  const head = `abc\u0000${'h'.repeat(20_000)}`
  const rows = {
    tool: toolOfBytes('tool', MAX + 1, head),
    diff: diffOfBytes('diff', MAX + 1, head)
  }
  for (const item of Object.values(rows)) {
    insertPreviewRow(db, item)
  }
  expect(previewPage(db, ['tool-call']).get('tool')).toEqual(cutHead(rows.tool, () => 'abc'))
  expect(previewPage(db, ['diff']).get('diff')).toEqual(cutHead(rows.diff, () => 'abc'))
})

it('reads a message past the ceiling as stored, never cutting a head-shaped field', () => {
  const db = previewJournalDatabase()
  databases.push(db)
  const message = (text: string): AgentJournalRenderItem => ({
    itemId: 'message',
    revision: 1,
    sequence: 1,
    observedAt: 1,
    body: { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text }] }
  })
  // Only tool-call and diff rows are cut: SQLite never parses another kind's JSON.
  const withHead = (item: AgentJournalRenderItem) =>
    JSON.stringify(item).replace(
      '"kind":"message"',
      `"kind":"message","output":{"head":"${'h'.repeat(20_000)}","truncated":false}`
    )
  const text = 'm'.repeat(MAX + 1 - withHead(message('')).length)
  const json = withHead(message(text))
  expect(json.length).toBe(MAX + 1)
  insertPreviewRow(db, message(text), json)
  const preview = previewPage(db, ['message']).get('message')
  expect(preview?.shortened).toBe(true)
  expect(preview).toEqual(projectJournalPreviewRow(json).item)
})

it('accepts a cut tool call up to the reply limit, and refuses one or a message past it', () => {
  // Cutting 1,000 head characters and `false` to `true` takes 1,001 bytes off the stored row.
  const head = 'h'.repeat(KEPT_HEAD + 1_000)
  const cases: [stored: number, fits: boolean][] = [
    [LIMIT + 1_001, true],
    [LIMIT + 1_002, false]
  ]
  for (const [stored, fits] of cases) {
    // One 64 MiB row held at a time.
    for (const db of databases.splice(0)) {
      db.close()
    }
    const db = previewJournalDatabase()
    databases.push(db)
    insertPreviewRow(db, toolOfBytes('tool', stored, head))
    if (fits) {
      const preview = previewPage(db, ['tool-call']).get('tool')
      expect(Buffer.byteLength(JSON.stringify(preview), 'utf8')).toBeLessThanOrEqual(MAX)
      expect(preview?.body.kind === 'tool-call' && preview.body.output).toEqual({
        head: '',
        byteLength: head.length * 2,
        digest: 'sha-out',
        truncated: true
      })
    } else {
      expect(() => previewPage(db, ['tool-call'])).toThrow(`exceeds ${LIMIT} bytes`)
    }
  }

  for (const db of databases.splice(0)) {
    db.close()
  }
  const db = previewJournalDatabase()
  databases.push(db)
  insertPreviewRow(db, {
    itemId: 'message',
    revision: 1,
    sequence: 1,
    observedAt: 1,
    body: {
      kind: 'message',
      role: 'assistant',
      blocks: [{ type: 'text', text: 'm'.repeat(LIMIT + 1) }]
    }
  })
  expect(() => previewPage(db, ['message'])).toThrow(`exceeds ${LIMIT} bytes`)
})
