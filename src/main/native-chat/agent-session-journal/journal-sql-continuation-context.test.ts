import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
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
import {
  ContinuedTranscriptMarkers,
  readContinuedFileExcerpt
} from '../conversation-context/agent-session-continued-transcript'
import { projectStructuredAgentSessionMessages } from '../../../shared/agent-session/view/structured-agent-session-message-projection'
import { projectSavedChatContextItems } from '../conversation-context/agent-session-saved-prompt-text'
import { buildAgentSessionHandoffContext } from '../../../shared/native-chat/transcript/agent-session-handoff-context'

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
})

it('uses the inline preview for a continued compressed output and restores full text on spill', () => {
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
    const compressed = readJournalDomainContinuation(compressedDb, target, {
      kind: 'continuation-context'
    })
    settleJournalLazyOutputs(compressed)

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
        head: '',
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

it('falls back to the inline preview on spill when a stored blob is corrupt', () => {
  const tool = makeTool('corrupt', 10, OUTPUT)
  const db = openDb([tool], true)
  const dir = mkdtempSync(join(tmpdir(), 'continuation-spill-corrupt-'))
  try {
    // Legacy rows can still carry a non-empty inline preview; new rows carry an empty preview.
    const row = db.prepare('SELECT payload_json FROM journal_items WHERE item_id=?').get('corrupt')!
    const expectedPreview = `${OUTPUT.slice(0, 512)}\n…\n${OUTPUT.slice(-512)}`
    const legacyPayload = JSON.parse(String(row.payload_json))
    legacyPayload.body.output.head = expectedPreview
    db.prepare('UPDATE journal_items SET payload_json=?, output_blob=? WHERE item_id=?').run(
      JSON.stringify(legacyPayload),
      Buffer.from([1, 0, 0, 0]),
      'corrupt'
    )
    const spillPath = join(dir, 'corrupt.spill')
    const spilled = readJournalDomainContinuation(db, target, {
      kind: 'continuation-spill',
      spill: { itemId: 'corrupt', revision: 1, field: 'output', path: spillPath }
    })
    expect(spilled).toEqual({
      kind: 'continuation-spill',
      bytes: Buffer.byteLength(expectedPreview, 'utf8')
    })
    expect(readFileSync(spillPath, 'utf8')).toBe(expectedPreview)
  } finally {
    rmSync(dir, { recursive: true, force: true })
    db.close()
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

it('handles legacy stored markers without jsonBytes by emitting the inline preview', () => {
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
    // Strip jsonBytes and keep a legacy preview to simulate a pre-v2 marker whose size is unknown.
    const expectedPreview = `${largeOutput.slice(0, 512)}\n…\n${largeOutput.slice(-512)}`
    const legacyPayload = JSON.parse(JSON.stringify(stored.item))
    legacyPayload.body.output.head = expectedPreview
    legacyPayload.body.output.stored = { truncated: true }
    db.prepare(`INSERT INTO journal_items(
      session_id, epoch, item_id, revision, sequence, sequence_index, ordinal,
      kind, lifecycle_state, hidden, context_clear, owner_fence, payload_json, output_blob
    ) VALUES('chat','epoch','legacy',1,10,0,1,'tool-call','completed',0,0,1,?,?)`).run(
      JSON.stringify(legacyPayload),
      stored.blob
    )

    const read = readJournalDomainContinuation(db, target, { kind: 'continuation-context' })
    settleJournalLazyOutputs(read)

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

it('recovers start and end diagnostic excerpts for Copy Context from spilled compressed tool outputs and diffs', async () => {
  const toolText = `DIAG-TOOL-START\n${'tool output body line\n'.repeat(2_000)}DIAG-TOOL-END`
  const diffText = `DIAG-DIFF-START\n${'+added unified diff line\n'.repeat(4_000)}DIAG-DIFF-END`
  const tool = makeTool('tool-diag', 10, toolText)
  const diff: AgentJournalRenderItem = {
    itemId: 'diff-diag',
    revision: 1,
    sequence: 11,
    observedAt: 11,
    body: {
      kind: 'diff',
      path: 'src/app.ts',
      patch: {
        head: diffText,
        byteLength: Buffer.byteLength(diffText, 'utf8'),
        digest: 'd-diff-diag',
        truncated: false
      }
    }
  }
  const db = openDb([tool, diff], true)
  const dir = mkdtempSync(join(tmpdir(), 'continuation-handoff-excerpt-'))
  try {
    const read = readJournalDomainContinuation(db, target, { kind: 'continuation-context' })
    settleJournalLazyOutputs(read)
    expect(read.kind).toBe('continuation-context')
    if (read.kind !== 'continuation-context') {
      return
    }
    expect(read.context.continued).toHaveLength(2)

    const markers = new ContinuedTranscriptMarkers()
    const items = [...read.context.items]
    const excerpts = new Map<number, string>()
    for (const [index, part] of read.context.continued.entries()) {
      items[part.index] = markers.mark(items[part.index]!, index)
      const spillPath = join(dir, `${part.itemId}.spill`)
      const spilled = readJournalDomainContinuation(db, target, {
        kind: 'continuation-spill',
        spill: { itemId: part.itemId, revision: part.revision, field: part.field, path: spillPath }
      })
      expect(spilled.kind).toBe('continuation-spill')
      excerpts.set(index, await readContinuedFileExcerpt(spillPath))
    }

    const messages = projectStructuredAgentSessionMessages(
      items,
      [],
      read.context.submissions,
      projectSavedChatContextItems
    )
    const handoff = buildAgentSessionHandoffContext(markers.excerpts(messages, excerpts))
    expect(handoff).toContain('DIAG-TOOL-START')
    expect(handoff).toContain('DIAG-TOOL-END')
    expect(handoff).toContain('DIAG-DIFF-START')
    expect(handoff).toContain('DIAG-DIFF-END')
  } finally {
    rmSync(dir, { recursive: true, force: true })
    db.close()
  }
})
