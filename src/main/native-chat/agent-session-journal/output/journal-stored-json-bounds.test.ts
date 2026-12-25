import { createHash } from 'node:crypto'
import { afterEach, expect, it } from 'vitest'
import type Database from '../../../sqlite/sync-database'
import type { AgentJournalRenderItem } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { boundedStoredJsonSql, shortenedJsonSql } from './journal-stored-json-bounds'
import { journalDomainClientFormColumns } from '../items/journal-domain-item-presentation'
import { ITEMS_BY_KIND_PAYLOAD_SQL } from '../items/journal-items-by-kind-page'
import {
  JOURNAL_PREVIEW_ITEM_MAX_BYTES,
  projectJournalPreviewRow
} from '../items/journal-preview-item-projection'
import { JOURNAL_READER_REPLY_BYTE_LIMIT } from '../sql-reader/journal-sql-reader-reply-limit'
import { readJournalDomainItems } from '../history/journal-sql-item-reads'
import {
  PREVIEW_TARGET,
  insertPreviewRow,
  previewJournalDatabase
} from '../items/journal-preview-rows.test-support'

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

function toolItem(itemId: string, head: string, input: string): AgentJournalRenderItem {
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
  return new Map(page.items.map((item) => [item.itemId, item]))
}

// Cutting a 20,000-character head to 16,384 brings a row just past the ceiling back within it, so a
// cut row comes back whole with its head cut, and an uncut one as a skeleton.
it('cuts a preview row head only past the item ceiling, leaving other kinds as stored', () => {
  const db = previewJournalDatabase()
  databases.push(db)
  const head = 'h'.repeat(20_000)
  const rows = {
    at: toolOfBytes('at', MAX, head),
    above: toolOfBytes('above', MAX + 1, head)
  }
  for (const row of Object.values(rows)) {
    insertPreviewRow(db, row)
  }
  const message: AgentJournalRenderItem = {
    itemId: 'message',
    revision: 1,
    sequence: 2,
    observedAt: 1,
    body: { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text: 'm'.repeat(MAX) }] }
  }
  insertPreviewRow(db, message)

  const tools = previewPage(db, ['tool-call'])
  expect(tools.get('at')).toEqual(rows.at)
  const above = rows.above.body.kind === 'tool-call' ? rows.above.body : undefined
  expect(tools.get('above')).toEqual({
    ...rows.above,
    body: { ...above, output: { ...above?.output, head: head.slice(0, 16_384), truncated: true } }
  })
  const preview = previewPage(db, ['message']).get('message')
  expect(preview?.shortened).toBe(true)
  expect(preview).toEqual(projectJournalPreviewRow(JSON.stringify(message)).item)
})
