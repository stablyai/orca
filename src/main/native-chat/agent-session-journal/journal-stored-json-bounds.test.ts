import { createHash } from 'node:crypto'
import { afterEach, expect, it } from 'vitest'
import type Database from '../../sqlite/sync-database'
import type { AgentJournalRenderItem } from '../../../shared/agent-session/journal/agent-session-journal-types'
import { boundedStoredJsonSql, shortenedJsonSql } from './journal-stored-json-bounds'
import { journalDomainClientFormColumns } from './journal-domain-item-presentation'
import { ITEMS_BY_KIND_PAYLOAD_SQL, ITEMS_BY_KIND_PREVIEW_SQL } from './journal-items-by-kind-page'
import { JOURNAL_PREVIEW_ITEM_MAX_BYTES } from './journal-preview-item-projection'
import { JOURNAL_READER_REPLY_BYTE_LIMIT } from './journal-sql-reader-reply-limit'
import { readJournalDomainItems } from './journal-sql-item-reads'
import {
  PREVIEW_PREFIX,
  PREVIEW_TARGET,
  insertPreviewRow,
  previewJournalDatabase
} from './journal-preview-rows.test-support'

const MiB = 2 ** 20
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

function previewSelect(db: Database.Database, itemId: string): string {
  const row = db.prepare(ITEMS_BY_KIND_PREVIEW_SQL).get(...PREVIEW_PREFIX, itemId)
  return String(row?.payload_json)
}

function previewPage(db: Database.Database, kinds: ['tool-call'] | ['message']) {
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
  return page.items
}

it('cuts a preview row only past the item ceiling, and only a head longer than the kept prefix', () => {
  const db = previewJournalDatabase()
  databases.push(db)
  const head = 'h'.repeat(20_000)
  const rows = {
    below: toolOfBytes('below', JOURNAL_PREVIEW_ITEM_MAX_BYTES - 1, head),
    at: toolOfBytes('at', JOURNAL_PREVIEW_ITEM_MAX_BYTES, head),
    above: toolOfBytes('above', JOURNAL_PREVIEW_ITEM_MAX_BYTES + 1, head),
    'short head': toolOfBytes('short head', 200 * 1024, 'h'.repeat(100))
  }
  for (const item of Object.values(rows)) {
    insertPreviewRow(db, item)
  }
  expect(previewSelect(db, 'below')).toBe(JSON.stringify(rows.below))
  expect(previewSelect(db, 'at')).toBe(JSON.stringify(rows.at))
  // A short head is left as it is, `truncated` included.
  expect(previewSelect(db, 'short head')).toBe(JSON.stringify(rows['short head']))
  const above: AgentJournalRenderItem = JSON.parse(previewSelect(db, 'above'))
  expect(above.body.kind === 'tool-call' && above.body.output).toEqual({
    head: 'h'.repeat(16_384),
    byteLength: 40_000,
    digest: 'sha-out',
    truncated: true
  })
})

it('reads a message past the ceiling as stored, never cutting a head-shaped field', () => {
  const db = previewJournalDatabase()
  databases.push(db)
  const message: AgentJournalRenderItem = {
    itemId: 'message',
    revision: 1,
    sequence: 1,
    observedAt: 1,
    body: {
      kind: 'message',
      role: 'assistant',
      blocks: [{ type: 'text', text: 'm'.repeat(200 * 1024) }]
    }
  }
  // Only tool-call and diff rows are cut: SQLite never parses another kind's JSON.
  const json = JSON.stringify(message).replace(
    '"kind":"message"',
    `"kind":"message","output":{"head":"${'h'.repeat(20_000)}"}`
  )
  insertPreviewRow(db, message, json)
  expect(previewSelect(db, 'message')).toBe(json)
})

it('previews a tool call stored past the reply limit, and still refuses a message past it', () => {
  const db = previewJournalDatabase()
  databases.push(db)
  const tool = toolItem('tool', 'h'.repeat(40 * MiB), 'i'.repeat(26 * MiB))
  insertPreviewRow(db, tool)
  const [preview] = previewPage(db, ['tool-call'])
  expect(Buffer.byteLength(JSON.stringify(preview), 'utf8')).toBeLessThanOrEqual(
    JOURNAL_PREVIEW_ITEM_MAX_BYTES
  )
  expect(preview?.body.kind === 'tool-call' && preview.body.output).toEqual({
    head: '',
    byteLength: 80 * MiB,
    digest: 'sha-out',
    truncated: true
  })

  const message: AgentJournalRenderItem = {
    itemId: 'message',
    revision: 1,
    sequence: 2,
    observedAt: 1,
    body: {
      kind: 'message',
      role: 'assistant',
      blocks: [{ type: 'text', text: 'm'.repeat(66 * MiB) }]
    }
  }
  insertPreviewRow(db, message)
  expect(() => previewPage(db, ['message'])).toThrow(
    `exceeds ${JOURNAL_READER_REPLY_BYTE_LIMIT} bytes`
  )
})
