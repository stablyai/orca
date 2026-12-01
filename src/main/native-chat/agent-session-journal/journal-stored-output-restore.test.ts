import type * as Zlib from 'node:zlib'
import { afterEach, expect, it, vi } from 'vitest'
import Database from '../../sqlite/sync-database'
import type { AgentJournalRenderItem } from '../../../shared/agent-session/journal/agent-session-journal-types'
import { migrateJournalDomainSchema } from './journal-domain-schema'
import { writeJournalDomainCurrentItem } from './journal-domain-current-item'
import { runJournalTransaction } from './database/journal-database'
import { JournalSqlScope } from './journal-sql-scope'
import { readOperationWindowItems } from './journal-operation-window-rows'
import { readJournalDomainLatestTaskList } from './journal-domain-latest-task-list'
import { readJournalDomainItems } from './journal-sql-item-reads'
import { readJournalDomainItemDetail } from './journal-domain-item-presentation'
import { readJournalStoredItem } from './journal-stored-output-rows'
import { readJournalSqlProjection } from './journal-sql-read-transaction'
import { measureJournalReaderReply } from './journal-sql-reader-reply-limit'
import { JournalSqlBatch } from './journal-sql-batch'
import { settleJournalLazyOutputs } from './journal-stored-output'
import { ITEMS_BY_KIND_PREVIEW_SQL } from './journal-items-by-kind-page'

const decodes = vi.hoisted(() => ({ count: 0 }))
vi.mock('node:zlib', async (load) => {
  const actual = await load<typeof Zlib>()
  return {
    ...actual,
    zstdDecompressSync: (...args: Parameters<typeof actual.zstdDecompressSync>) => {
      decodes.count++
      return actual.zstdDecompressSync(...args)
    }
  }
})

const target = { sessionId: 'chat', epoch: 'epoch' }
const prefix = [target.sessionId, target.epoch] as const
const OUTPUT = 'line of tool output\n'.repeat(2_000)
const databases: Database.Database[] = []
afterEach(() => {
  for (const db of databases.splice(0)) {
    db.close()
  }
})

function chat(): Database.Database {
  const db = new Database(':memory:')
  databases.push(db)
  migrateJournalDomainSchema(db)
  db.prepare(`INSERT INTO journal_chat_state(session_id,workspace_id,epoch,last_sequence,highest_fence)
    VALUES('chat','workspace','epoch',10,1)`).run()
  const item: AgentJournalRenderItem = {
    itemId: 'tool',
    revision: 1,
    sequence: 10,
    observedAt: 1,
    body: {
      kind: 'tool-call',
      name: 'shell',
      callId: 'tool',
      input: { command: 'cat big.log' },
      state: 'completed',
      output: { head: OUTPUT, byteLength: OUTPUT.length, digest: 'd', truncated: false }
    }
  }
  runJournalTransaction(db, () =>
    writeJournalDomainCurrentItem(db, target, { item, hidden: false, ownerFence: 1 })
  )
  return db
}

it('decompresses a stored output only when a read uses it', () => {
  const db = chat()
  const row = db.prepare(`SELECT payload_json, output_blob FROM journal_items`).get()!
  expect(row.output_blob).toBeInstanceOf(Uint8Array)
  decodes.count = 0

  // Reads that look only at a tool call's name, input or state never decode its output.
  const item = readJournalStoredItem(db, prefix, row.payload_json)
  expect(item.body.kind === 'tool-call' && [item.body.name, item.body.state]).toEqual([
    'shell',
    'completed'
  ])
  const scope = new JournalSqlScope(db, target.sessionId, target.epoch)
  const decoded = scope.decode<AgentJournalRenderItem>(row.payload_json)
  expect(decoded.body.kind === 'tool-call' && decoded.body.input).toEqual({
    command: 'cat big.log'
  })
  readOperationWindowItems(scope, 0, { withoutToolOutput: true })
  readJournalDomainLatestTaskList(scope)
  readJournalDomainItems(db, target, {
    kind: 'items-by-kind',
    kinds: ['tool-call'],
    afterOrdinal: -1,
    limit: 10,
    outputs: 'preview'
  })
  expect(decodes.count).toBe(0)

  // Using the output, sending the item or reading it whole restores the full text.
  expect(structuredClone(item).body).toMatchObject({ output: { head: OUTPUT, truncated: false } })
  expect(readJournalDomainItemDetail(db, target, 'tool')?.body).toMatchObject({
    output: { head: OUTPUT, truncated: false }
  })
  expect(decodes.count).toBe(2)
})

it('restores what a read sends inside its snapshot, so the reply is measured at full size', () => {
  const db = chat()
  decodes.count = 0
  const items = readJournalSqlProjection(db, target.sessionId, (scope) =>
    readOperationWindowItems(scope, 0, {})
  )
  expect(decodes.count).toBe(1)
  const tool = items.find((item) => item.itemId === 'tool')!
  expect(Object.getOwnPropertyDescriptor(tool.body, 'output')?.get).toBeUndefined()
  expect(measureJournalReaderReply({ type: 'point', id: 1, result: items }).bytes).toBeGreaterThan(
    OUTPUT.length
  )
})

it('walks no reply that holds no lazy output, and never into tool inputs, at any width', () => {
  const db = chat()
  const row = db.prepare(`SELECT payload_json FROM journal_items`).get()!
  const touched = { reply: 0, inputs: 0 }
  // Enumerating a tool input, or reading the reply's items, counts as a visit.
  const counted = <T extends object>(value: T): T =>
    new Proxy(value, {
      ownKeys: (target) => {
        touched.inputs++
        return Reflect.ownKeys(target)
      }
    })
  const read = (width: number, decodeAndDrop: boolean) => {
    touched.reply = touched.inputs = 0
    const reply = readJournalSqlProjection(db, target.sessionId, (scope) => {
      if (decodeAndDrop) {
        scope.decode<AgentJournalRenderItem>(row.payload_json)
      }
      const items = Array.from({ length: width }, (_, i) => ({
        itemId: `item-${i}`,
        body: { kind: 'tool-call', input: counted({ command: `run ${i}` }) }
      }))
      return {
        get items() {
          touched.reply++
          return items
        }
      }
    })
    // The reply step's catch-all finds nothing left to restore.
    settleJournalLazyOutputs({ type: 'point', id: 1, result: reply })
    return { ...touched }
  }
  decodes.count = 0
  for (const width of [100, 1_000]) {
    expect(read(width, false)).toEqual({ reply: 0, inputs: 0 })
    expect(read(width, true).inputs).toBe(0)
  }
  expect(decodes.count).toBe(0)
})

it('restores a write batch result in its own command, before a later write changes the row', async () => {
  const db = chat()
  const row = db.prepare(`SELECT payload_json FROM journal_items`).get()!
  const { outcomes } = await new JournalSqlBatch(db).run(['read', 'rewrite'], (command) => {
    if (command === 'read') {
      return readJournalStoredItem(db, prefix, row.payload_json)
    }
    db.prepare(`UPDATE journal_items SET revision=revision+1`).run()
    return null
  })
  const read = outcomes[0]!.committed ? outcomes[0]!.value : null
  expect(Object.getOwnPropertyDescriptor(read!.body, 'output')?.get).toBeUndefined()
  expect(read!.body).toMatchObject({ output: { head: OUTPUT, truncated: false } })
})

it('omits item_owner_json from preview items-by-kind queries while preserving it on full reads', () => {
  expect(ITEMS_BY_KIND_PREVIEW_SQL).not.toContain('item_owner_json')
  const db = chat()
  const owner = { botId: 'bot-1', name: 'Triage Bot' }
  const mailItem: AgentJournalRenderItem = {
    itemId: 'mail-1',
    revision: 1,
    sequence: 11,
    observedAt: 2,
    body: {
      kind: 'message',
      role: 'user',
      blocks: [{ kind: 'text', text: 'item update' }],
      itemOwner: owner
    }
  }
  runJournalTransaction(db, () =>
    writeJournalDomainCurrentItem(db, target, { item: mailItem, hidden: false, ownerFence: 1 })
  )
  const stored = db
    .prepare(`SELECT item_owner_json FROM journal_items WHERE item_id='mail-1'`)
    .get()!
  expect(stored.item_owner_json).toBe(JSON.stringify(owner))

  const preview = readJournalDomainItems(db, target, {
    kind: 'items-by-kind',
    kinds: ['message'],
    afterOrdinal: -1,
    limit: 10,
    outputs: 'preview'
  })
  expect(preview.kind).toBe('items-by-kind')
  if (preview.kind === 'items-by-kind') {
    expect(preview.items).toHaveLength(1)
    expect(preview.items[0]!.body.kind).toBe('message')
    if (preview.items[0]!.body.kind === 'message') {
      expect(preview.items[0]!.body.itemOwner).toBeUndefined()
    }
  }

  const full = readJournalDomainItems(db, target, {
    kind: 'items-by-kind',
    kinds: ['message'],
    afterOrdinal: -1,
    limit: 10
  })
  expect(full.kind).toBe('items-by-kind')
  if (full.kind === 'items-by-kind') {
    expect(full.items).toHaveLength(1)
    expect(full.items[0]!.body.kind).toBe('message')
    if (full.items[0]!.body.kind === 'message') {
      expect(full.items[0]!.body.itemOwner).toEqual(owner)
    }
  }
})
