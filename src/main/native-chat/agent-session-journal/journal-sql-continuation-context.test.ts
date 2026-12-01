import type * as Zlib from 'node:zlib'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import Database from '../../sqlite/sync-database'
import type { AgentJournalRenderItem } from '../../../shared/agent-session/journal/agent-session-journal-types'
import { migrateJournalDomainSchema } from './journal-domain-schema'
import { writeJournalDomainCurrentItem } from './journal-domain-current-item'
import { runJournalTransaction } from './database/journal-database'
import { readJournalDomainContinuation } from './journal-sql-continuation-context'
import {
  setJournalStoredOutputWrites,
  settleJournalLazyOutputs,
  storeJournalItemOutput
} from './journal-stored-output'

const decodes = vi.hoisted((): { count: number; maxLimits: number[] } => ({
  count: 0,
  maxLimits: []
}))
vi.mock('node:zlib', async (load) => {
  const actual = await load<typeof Zlib>()
  return {
    ...actual,
    zstdDecompressSync: (...args: Parameters<typeof actual.zstdDecompressSync>) => {
      decodes.count++
      const opts = args[1]
      if (opts && typeof opts.maxOutputLength === 'number') {
        decodes.maxLimits.push(opts.maxOutputLength)
      }
      return actual.zstdDecompressSync(...args)
    }
  }
})

const target = { sessionId: 'chat', epoch: 'epoch' }
// Three UTF-8 bytes per character: the row passes 64 KiB in bytes, not in characters.
const INPUT = '漢'.repeat(18_000)
const OUTPUT = 'line of tool output\n'.repeat(2_000)

function makeTool(
  itemId: string,
  sequence: number,
  output: string,
  input: Record<string, unknown> = { text: INPUT }
): AgentJournalRenderItem {
  return {
    itemId,
    revision: 1,
    sequence,
    observedAt: sequence,
    body: {
      kind: 'tool-call',
      name: 'shell',
      callId: itemId,
      input,
      state: 'completed',
      output: {
        head: output,
        byteLength: Buffer.byteLength(output, 'utf8'),
        digest: `d-${itemId}`,
        truncated: false
      }
    }
  }
}

function openDb(items: AgentJournalRenderItem[], writes: boolean): Database.Database {
  setJournalStoredOutputWrites(writes)
  const db = new Database(':memory:')
  migrateJournalDomainSchema(db)
  const lastSequence = items.at(-1)?.sequence ?? 1
  db.prepare(`INSERT INTO journal_chat_state(session_id,workspace_id,epoch,last_sequence,highest_fence)
    VALUES('chat','workspace','epoch',?,1)`).run(lastSequence)
  runJournalTransaction(db, () => {
    for (const item of items) {
      writeJournalDomainCurrentItem(db, target, { item, hidden: false, ownerFence: 1 })
    }
  })
  return db
}

afterEach(() => {
  setJournalStoredOutputWrites(true)
  decodes.count = 0
  decodes.maxLimits.length = 0
})

it('uses the inline preview for a continued compressed output without decompressing its blob', () => {
  const tool = makeTool('tool', 10, OUTPUT)
  const inlineDb = openDb([tool], false)
  const compressedDb = openDb([tool], true)
  try {
    const inlineStored = inlineDb
      .prepare('SELECT octet_length(output_blob) IS NOT NULL AS stored FROM journal_items')
      .get()!.stored
    const compressedStored = compressedDb
      .prepare('SELECT octet_length(output_blob) IS NOT NULL AS stored FROM journal_items')
      .get()!.stored
    expect([inlineStored, compressedStored]).toEqual([0, 1])

    const inline = readJournalDomainContinuation(inlineDb, target, { kind: 'continuation-context' })
    decodes.count = 0
    const compressed = readJournalDomainContinuation(compressedDb, target, {
      kind: 'continuation-context'
    })
    settleJournalLazyOutputs(compressed)

    expect(decodes.count).toBe(0)
    expect(inline.kind).toBe('continuation-context')
    expect(compressed.kind).toBe('continuation-context')
    if (inline.kind !== 'continuation-context' || compressed.kind !== 'continuation-context') {
      return
    }
    expect(compressed.context.continued).toEqual(inline.context.continued)
    expect(compressed.context.continued).toEqual([
      { index: 0, itemId: 'tool', revision: 1, field: 'output', bytes: OUTPUT.length }
    ])
    const item = compressed.context.items[0]!
    expect(item.body.kind).toBe('tool-call')
    if (item.body.kind === 'tool-call') {
      expect(item.body.output).toEqual({
        head: `${OUTPUT.slice(0, 512)}\n…\n${OUTPUT.slice(-512)}`,
        byteLength: OUTPUT.length,
        digest: 'd-tool',
        truncated: false
      })
    }

    // Spill still restores the full compressed output when a full snapshot is written.
    const dir = mkdtempSync(join(tmpdir(), 'continuation-spill-'))
    try {
      const spillPath = join(dir, 'tool.spill')
      const spilled = readJournalDomainContinuation(compressedDb, target, {
        kind: 'continuation-spill',
        spill: { itemId: 'tool', revision: 1, field: 'output', path: spillPath }
      })
      expect(spilled).toEqual({ kind: 'continuation-spill', bytes: OUTPUT.length })
      expect(readFileSync(spillPath, 'utf8')).toBe(OUTPUT)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  } finally {
    inlineDb.close()
    compressedDb.close()
  }
})

it('restores small stored outputs in full just like inline rows', () => {
  const smallOutput = 'small output line\n'.repeat(500)
  const tool = makeTool('small', 10, smallOutput, { command: 'ls' })
  const inlineDb = openDb([tool], false)
  const compressedDb = openDb([tool], true)
  try {
    const inline = readJournalDomainContinuation(inlineDb, target, { kind: 'continuation-context' })
    const compressed = readJournalDomainContinuation(compressedDb, target, {
      kind: 'continuation-context'
    })
    settleJournalLazyOutputs(compressed)
    expect(compressed).toEqual(inline)
    expect(compressed.kind === 'continuation-context' && compressed.context.continued).toEqual([])
  } finally {
    inlineDb.close()
    compressedDb.close()
  }
})

it('checks maxReplyBytes before decompressing over-budget stored rows', () => {
  const smallOutput = 'small output line\n'.repeat(600) // ~10.8 KiB
  const items = Array.from({ length: 6 }, (_, index) =>
    makeTool(`tool-${index}`, index + 1, smallOutput, { command: `cmd-${index}` })
  )
  const db = openDb(items, true)
  try {
    decodes.count = 0
    const read = readJournalDomainContinuation(db, target, {
      kind: 'continuation-context',
      maxReplyBytes: 25 * 1024
    })
    settleJournalLazyOutputs(read)
    expect(read.kind).toBe('continuation-context')
    if (read.kind === 'continuation-context') {
      expect(read.context.items.length).toBe(2)
      expect(decodes.count).toBe(2)
    }
  } finally {
    db.close()
  }
})

it('bounds decompression for legacy stored markers without jsonBytes', () => {
  const largeOutput = 'x'.repeat(512 * 1024)
  const tool = makeTool('legacy', 10, largeOutput, { command: 'cat huge.log' })
  const stored = storeJournalItemOutput(tool)
  expect(stored).not.toBeNull()
  if (!stored) {
    return
  }
  const db = new Database(':memory:')
  try {
    migrateJournalDomainSchema(db)
    db.prepare(`INSERT INTO journal_chat_state(session_id,workspace_id,epoch,last_sequence,highest_fence)
      VALUES('chat','workspace','epoch',10,1)`).run()
    // Strip jsonBytes and mark truncated to simulate a legacy stored marker whose size is unknown.
    const legacyPayload = JSON.parse(JSON.stringify(stored.item))
    legacyPayload.body.output.stored = { truncated: true }
    db.prepare(`INSERT INTO journal_items(
      session_id, epoch, item_id, revision, sequence, sequence_index, ordinal,
      kind, lifecycle_state, hidden, context_clear, owner_fence, payload_json, output_blob
    ) VALUES('chat','epoch','legacy',1,10,0,1,'tool-call','completed',0,0,1,?,?)`).run(
      JSON.stringify(legacyPayload),
      stored.blob
    )

    decodes.count = 0
    decodes.maxLimits.length = 0
    const read = readJournalDomainContinuation(db, target, { kind: 'continuation-context' })
    settleJournalLazyOutputs(read)

    expect(decodes.count).toBe(1)
    expect(decodes.maxLimits[0]).toBeLessThanOrEqual(32 * 1024 * 6 + 2)
    expect(read.kind).toBe('continuation-context')
    if (read.kind === 'continuation-context') {
      expect(read.context.continued).toEqual([
        { index: 0, itemId: 'legacy', revision: 1, field: 'output', bytes: largeOutput.length }
      ])
      const item = read.context.items[0]!
      expect(item.body.kind === 'tool-call' && item.body.output?.head).toBe(
        `${largeOutput.slice(0, 512)}\n…\n${largeOutput.slice(-512)}`
      )
    }
  } finally {
    db.close()
  }
})
