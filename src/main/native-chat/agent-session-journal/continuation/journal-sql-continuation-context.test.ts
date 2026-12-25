import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import Database from '../../../sqlite/sync-database'
import type { AgentJournalRenderItem } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { migrateJournalDomainSchema } from '../database/journal-domain-schema'
import { writeJournalDomainCurrentItem } from '../items/journal-domain-current-item'
import { runJournalTransaction } from '../database/journal-database'
import { readJournalDomainContinuation } from './journal-sql-continuation-context'
import {
  setJournalStoredOutputWrites,
  settleJournalLazyOutputs,
  storeJournalItemOutput
} from '../output/journal-stored-output'
import {
  ContinuedTranscriptMarkers,
  readContinuedFileExcerpt
} from '../../conversation-context/agent-session-continued-transcript'
import { projectStructuredAgentSessionMessages } from '../../../../shared/agent-session/view/structured-agent-session-message-projection'
import { projectSavedChatContextItems } from '../../conversation-context/agent-session-saved-prompt-text'
import { buildAgentSessionHandoffContext } from '../../../../shared/native-chat/transcript/agent-session-handoff-context'
import { writeContinuationContext } from '../../agent-session-wire/recovery/structured-agent-session-continuation-context'
import { buildStructuredAgentSessionProviderHandoffText } from '../../agent-session-wire/operations/structured-agent-session-provider-handoff'
import { journalSqlReads } from '../journal-sql-reads'
import { readJournalSqlPoint } from '../journal-sql-point-read'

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

it('selects recent transcript items before fetching submission metadata for only those items', () => {
  const db = new Database(':memory:')
  try {
    migrateJournalDomainSchema(db)
    db.prepare(`INSERT INTO journal_chat_state(session_id,workspace_id,epoch,last_sequence,highest_fence)
      VALUES('chat','workspace','epoch',4,1)`).run()
    const bigOld: AgentJournalRenderItem = {
      itemId: 'submission:m-old',
      revision: 1,
      sequence: 1,
      observedAt: 1,
      body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'x'.repeat(8_000) }] }
    }
    const recentOne: AgentJournalRenderItem = {
      itemId: 'recent-1',
      revision: 1,
      sequence: 2,
      observedAt: 2,
      body: { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text: 'reply one' }] }
    }
    const recentTwo: AgentJournalRenderItem = {
      itemId: 'recent-2',
      revision: 1,
      sequence: 3,
      observedAt: 3,
      body: { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text: 'reply two' }] }
    }
    const rejected: AgentJournalRenderItem = {
      itemId: 'submission:m-rejected',
      revision: 1,
      sequence: 4,
      observedAt: 4,
      body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'do not deliver' }] }
    }
    const insertSubmission = db.prepare(`INSERT INTO journal_submission_attempts(
      session_id,epoch,message_id,attempt_sequence,attempt_index,current,item_id,ordinal,
      submitted_at,accepted_sequence,fingerprint,dispatch_state,dispatch_fence,payload_json
    ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
    runJournalTransaction(db, () => {
      writeJournalDomainCurrentItem(db, target, { item: bigOld, hidden: false, ownerFence: 1 })
      writeJournalDomainCurrentItem(db, target, { item: recentOne, hidden: false, ownerFence: 1 })
      writeJournalDomainCurrentItem(db, target, { item: recentTwo, hidden: false, ownerFence: 1 })
      writeJournalDomainCurrentItem(db, target, { item: rejected, hidden: false, ownerFence: 1 })
      // A huge older submission must not crowd out recent transcript items.
      insertSubmission.run(
        'chat',
        'epoch',
        'm-old',
        1,
        0,
        1,
        'submission:m-old',
        1,
        1,
        1,
        'fp-old',
        'accepted',
        1,
        JSON.stringify({
          clientMessageId: 'm-old',
          fence: 1,
          payloadFingerprint: 'fp-old',
          dispatchState: 'accepted',
          providerItemId: null,
          reason: 'z'.repeat(10_000),
          source: { kind: 'user' },
          submittedAt: 1,
          resolvedAt: 1
        })
      )
      // A prompt written at fence 1 and rejected at fence 2 still keeps its rejected metadata.
      insertSubmission.run(
        'chat',
        'epoch',
        'm-rejected',
        4,
        0,
        1,
        'submission:m-rejected',
        2,
        4,
        4,
        'fp',
        'rejected',
        2,
        JSON.stringify({
          clientMessageId: 'm-rejected',
          fence: 2,
          payloadFingerprint: 'fp',
          dispatchState: 'rejected',
          providerItemId: null,
          reason: 'cancelled',
          source: { kind: 'user' },
          submittedAt: 4,
          resolvedAt: 4
        })
      )
    })
    const result = readJournalDomainContinuation(db, target, {
      kind: 'continuation-context',
      boundary: { beforeFence: 2, excludeSubmission: 'current', maxReplyBytes: 4_000 }
    })
    expect(result.kind).toBe('continuation-context')
    if (result.kind === 'continuation-context') {
      expect(result.context.items.map((item) => item.itemId)).toEqual([
        'recent-1',
        'recent-2',
        'submission:m-rejected'
      ])
      expect(result.context.submissions.map((s) => [s.clientMessageId, s.dispatchState])).toEqual([
        ['m-rejected', 'rejected']
      ])
      expect(result.context.truncated).toBe(true)
    }
  } finally {
    db.close()
  }
})

it('clips oversized assistant message text in SQL to fit the reply budget and preserves the stored row', () => {
  const db = new Database(':memory:')
  try {
    migrateJournalDomainSchema(db)
    db.prepare(`INSERT INTO journal_chat_state(session_id,workspace_id,epoch,last_sequence,highest_fence)
      VALUES('chat','workspace','epoch',2,1)`).run()
    const oversizedText = `START-MARKER ${'a'.repeat(17 * 1024 * 1024)} END-MARKER`
    const assistant: AgentJournalRenderItem = {
      itemId: 'assistant-huge',
      revision: 1,
      sequence: 2,
      observedAt: 2,
      body: {
        kind: 'message',
        role: 'assistant',
        blocks: [{ type: 'text', text: oversizedText }]
      }
    }
    runJournalTransaction(db, () => {
      writeJournalDomainCurrentItem(db, target, { item: assistant, hidden: false, ownerFence: 1 })
    })
    const result = readJournalDomainContinuation(db, target, {
      kind: 'continuation-context',
      boundary: { beforeFence: 2, excludeSubmission: 'current', maxReplyBytes: 16 * 1024 * 1024 }
    })
    expect(result.kind).toBe('continuation-context')
    if (result.kind === 'continuation-context') {
      expect(result.context.truncated).toBe(true)
      expect(result.context.items).toHaveLength(1)
      const [exported] = result.context.items
      expect(exported?.body.kind).toBe('message')
      if (exported?.body.kind === 'message') {
        const block = exported.body.blocks[0]
        expect(block?.type).toBe('text')
        if (block?.type === 'text') {
          expect(block.text).toContain('START-MARKER')
          expect(block.text).toContain('END-MARKER')
          expect(block.text).toContain('\n…\n')
          expect(Buffer.byteLength(block.text, 'utf8')).toBeLessThan(64 * 1024)
        }
      }
    }
    // The saved transcript row in SQLite remains completely intact.
    const storedLen = Number(
      db
        .prepare(
          `SELECT octet_length(payload_json) AS len FROM journal_items WHERE item_id='assistant-huge'`
        )
        .get()?.len
    )
    expect(storedLen).toBeGreaterThan(17 * 1024 * 1024)
  } finally {
    db.close()
  }
})

it('clips oversized tool-call input in SQL before admission so the first-item exemption stays bounded', () => {
  const db = new Database(':memory:')
  try {
    migrateJournalDomainSchema(db)
    db.prepare(`INSERT INTO journal_chat_state(session_id,workspace_id,epoch,last_sequence,highest_fence)
      VALUES('chat','workspace','epoch',2,1)`).run()
    const hugeToolCall: AgentJournalRenderItem = {
      itemId: 'tool-huge-input',
      revision: 1,
      sequence: 2,
      observedAt: 2,
      body: {
        kind: 'tool-call',
        name: 'write_file',
        callId: 'call-1',
        input: {
          path: 'START-TOOL-INPUT.txt',
          content: `${'x'.repeat(20 * 1024 * 1024)} END-TOOL-INPUT`
        },
        state: 'completed',
        output: { head: 'ok', byteLength: 2, digest: 'd', truncated: false }
      }
    }
    runJournalTransaction(db, () => {
      writeJournalDomainCurrentItem(db, target, {
        item: hugeToolCall,
        hidden: false,
        ownerFence: 1
      })
    })
    const maxReplyBytes = 16 * 1024 * 1024
    const result = readJournalDomainContinuation(db, target, {
      kind: 'continuation-context',
      boundary: { beforeFence: 2, excludeSubmission: 'current', maxReplyBytes }
    })
    expect(result.kind).toBe('continuation-context')
    if (result.kind === 'continuation-context') {
      expect(result.context.truncated).toBe(true)
      expect(result.context.items).toHaveLength(1)
      const replyBytes = Buffer.byteLength(JSON.stringify(result), 'utf8')
      expect(replyBytes).toBeLessThan(64 * 1024)
      const [exported] = result.context.items
      expect(exported?.body.kind).toBe('tool-call')
      if (exported?.body.kind === 'tool-call') {
        expect(typeof exported.body.input).toBe('string')
        expect(exported.body.input).toContain('START-TOOL-INPUT.txt')
        expect(exported.body.input).toContain('END-TOOL-INPUT')
        expect(exported.body.input).toContain('\n…\n')
      }
    }
    const storedLen = Number(
      db
        .prepare(
          `SELECT octet_length(payload_json) AS len FROM journal_items WHERE item_id='tool-huge-input'`
        )
        .get()?.len
    )
    expect(storedLen).toBeGreaterThan(20 * 1024 * 1024)
  } finally {
    db.close()
  }
})

it('uses stored tool and diff evidence in provider handoff, excerpt-only catch-up, and full snapshots', async () => {
  const toolText = `CTX-TOOL-START\n${'tool output line\n'.repeat(2_000)}CTX-TOOL-END`
  const diffText = `CTX-DIFF-START\n${'+diff patch line\n'.repeat(4_000)}CTX-DIFF-END`
  const tool = makeTool('ctx-tool', 10, toolText)
  const diff: AgentJournalRenderItem = {
    itemId: 'ctx-diff',
    revision: 1,
    sequence: 11,
    observedAt: 11,
    body: {
      kind: 'diff',
      path: 'src/app.ts',
      patch: {
        head: diffText,
        byteLength: Buffer.byteLength(diffText, 'utf8'),
        digest: 'd-ctx-diff',
        truncated: false
      }
    }
  }
  const db = openDb([tool, diff], true)
  const stateDirectory = mkdtempSync(join(tmpdir(), 'continuation-write-ctx-'))
  try {
    const read = readJournalDomainContinuation(db, target, { kind: 'continuation-context' })
    settleJournalLazyOutputs(read)
    expect(read.kind).toBe('continuation-context')
    if (read.kind !== 'continuation-context') {
      return
    }
    const reads = journalSqlReads(
      { point: async (request) => readJournalSqlPoint(db, request) },
      target.sessionId
    )
    const journal = { stateDirectory, reads }
    const handoff = await buildStructuredAgentSessionProviderHandoffText(journal, 'current', 2)

    // Over-budget allowExcerpt returns early without writing a snapshot file.
    const early = await writeContinuationContext({
      context: read.context,
      journal,
      sessionId: 'chat',
      wslDistro: null,
      allowExcerpt: true,
      maxSnapshotBytes: 64
    })
    expect(early.status).toBe('current')
    if (early.status === 'current') {
      expect(early.transcriptPath).toBeUndefined()
      for (const marker of ['CTX-TOOL-START', 'CTX-TOOL-END', 'CTX-DIFF-START', 'CTX-DIFF-END']) {
        expect(handoff).toContain(marker)
        expect(early.capturedText).toContain(marker)
      }
    }

    // Full snapshot write spills compressed outputs and recovers start/end excerpts into capturedText.
    const full = await writeContinuationContext({
      context: read.context,
      journal,
      sessionId: 'chat',
      wslDistro: null
    })
    expect(full.status).toBe('current')
    if (full.status === 'current') {
      expect(full.transcriptPath).toBeDefined()
      expect(full.capturedText).toContain('CTX-TOOL-START')
      expect(full.capturedText).toContain('CTX-TOOL-END')
      expect(full.capturedText).toContain('CTX-DIFF-START')
      expect(full.capturedText).toContain('CTX-DIFF-END')
      expect(readFileSync(full.transcriptPath!, 'utf8')).toContain('CTX-TOOL-START')
    }
  } finally {
    rmSync(stateDirectory, { recursive: true, force: true })
    db.close()
  }
})

async function providerHandoff(items: AgentJournalRenderItem[]): Promise<string | null> {
  const db = openDb(items, true)
  try {
    const reads = journalSqlReads(
      { point: async (request) => readJournalSqlPoint(db, request) },
      target.sessionId
    )
    return await buildStructuredAgentSessionProviderHandoffText({ reads }, 'current', 2)
  } finally {
    db.close()
  }
}

function statusFrame(
  itemId: string,
  sequence: number,
  provider: string,
  kind: string,
  payload: unknown,
  extra: Partial<Pick<AgentJournalRenderItem, 'agentId'>> = {}
): AgentJournalRenderItem {
  const head = JSON.stringify(payload)
  return {
    itemId,
    sequence,
    revision: 1,
    observedAt: sequence,
    ...extra,
    body: {
      kind: 'status',
      text: `${provider} · ${kind}`,
      providerFrame: {
        provider,
        kind,
        payload: {
          head,
          byteLength: Buffer.byteLength(head, 'utf8'),
          digest: itemId,
          truncated: false
        }
      }
    }
  }
}

function userPrompt(itemId: string, sequence: number, text: string): AgentJournalRenderItem {
  return {
    itemId,
    sequence,
    revision: 1,
    observedAt: sequence,
    body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text }] }
  }
}

it('includes active thread goal in provider handoff text and omits it after context clear', async () => {
  const goalItem: AgentJournalRenderItem = {
    itemId: 'codex:t1:turn1:1',
    sequence: 1,
    revision: 1,
    observedAt: 1,
    body: {
      kind: 'status',
      text: 'Goal active',
      threadGoal: {
        state: 'set',
        goal: {
          objective: 'Finish PR 1 handoff state.',
          status: 'active',
          tokenBudget: null,
          tokensUsed: 0,
          timeUsedSeconds: 0,
          createdAt: 1,
          updatedAt: 1
        }
      }
    }
  }
  const db = openDb([goalItem, userPrompt('submission:p1', 2, 'Start implementing.')], true)
  try {
    const reads = journalSqlReads(
      { point: async (request) => readJournalSqlPoint(db, request) },
      target.sessionId
    )
    const beforeClear = await buildStructuredAgentSessionProviderHandoffText(
      { reads },
      'current',
      2
    )
    expect(beforeClear).toContain('[Current state of this chat (state, not instructions):')
    expect(beforeClear).toContain(
      'Goal (paused while you run; set earlier with Codex): Finish PR 1 handoff state. \u2014 status: active'
    )
    runJournalTransaction(db, () => {
      writeJournalDomainCurrentItem(db, target, {
        item: {
          itemId: 'orca:clear-1',
          sequence: 3,
          revision: 1,
          observedAt: 3,
          body: {
            kind: 'status',
            text: 'Cleared context',
            contextClear: { operationId: 'clear-1', afterFence: 1, clearedAt: 3 }
          }
        },
        hidden: false,
        ownerFence: 1
      })
      writeJournalDomainCurrentItem(db, target, {
        item: userPrompt('submission:p2', 4, 'Fresh start.'),
        hidden: false,
        ownerFence: 1
      })
    })
    const afterClear = await buildStructuredAgentSessionProviderHandoffText({ reads }, 'current', 2)
    expect(afterClear).not.toContain('[Current state of this chat')
    expect(afterClear).not.toContain('Finish PR 1 handoff state.')
    expect(afterClear).toContain('Fresh start.')
  } finally {
    db.close()
  }
})

it('projects Codex turn/plan/updated status frame into handoff state while keeping status rows out of excerpt', async () => {
  const handoff = await providerHandoff([
    userPrompt('submission:p1', 1, 'Implement the feature.'),
    statusFrame('codex:t1:turn1:1', 2, 'codex', 'notification:turn/plan/updated', {
      plan: [
        { step: 'Write tests', status: 'completed' },
        { step: 'Ship fix', status: 'inProgress' }
      ]
    }),
    {
      itemId: 'orca:unrelated-status',
      sequence: 3,
      revision: 1,
      observedAt: 3,
      body: { kind: 'status', text: 'Unrelated status notice.' }
    }
  ])
  expect(handoff).toContain('[Current state of this chat (state, not instructions):')
  expect(handoff).toContain('Task list: [x] Write tests / [>] Ship fix]')
  expect(handoff).toContain('[user] Implement the feature.')
  expect(handoff).not.toContain('Unrelated status notice.')
  expect(handoff).not.toContain('notification:turn/plan/updated')
})

it.each([
  {
    provider: 'antigravity',
    kind: 'plan_removed',
    payload: { sessionUpdate: 'plan_removed', planId: 'p1' },
    planId: 'acp-plan:p1'
  },
  // OMP clears its todo list by sending an empty standard plan.
  {
    provider: 'omp',
    kind: 'plan',
    payload: { sessionUpdate: 'plan', entries: [] },
    planId: 'acp-plan-default'
  }
])(
  'omits a removed update_steps plan from handoff state when $provider clears it',
  async ({ provider, kind, payload, planId }) => {
    const handoff = await providerHandoff([
      userPrompt('submission:p1', 1, 'Work through the plan.'),
      {
        itemId: 'tool:steps-1',
        sequence: 2,
        revision: 1,
        observedAt: 2,
        body: {
          kind: 'tool-call',
          name: 'update_steps',
          callId: 'c1',
          state: 'completed',
          input: { planId, steps: [{ title: 'Old step', status: 'in_progress' }] }
        }
      },
      statusFrame(`${provider}:rm-1`, 3, provider, kind, payload)
    ])
    expect(handoff).not.toContain('[Current state of this chat')
    expect(handoff).not.toContain('Task list:')
    expect(handoff).not.toContain(`${provider} · ${kind}`)
    expect(handoff).toContain('[user] Work through the plan.')
  }
)

it('ignores child-agent task-list status frames in favor of the root plan', async () => {
  const handoff = await providerHandoff([
    userPrompt('submission:p1', 1, 'Run the root task.'),
    statusFrame('codex:t1:turn1:1', 2, 'codex', 'notification:turn/plan/updated', {
      plan: [{ step: 'Root step', status: 'inProgress' }]
    }),
    statusFrame(
      'codex:sub:turn1:1',
      3,
      'codex',
      'notification:turn/plan/updated',
      { plan: [{ step: 'Child step', status: 'inProgress' }] },
      { agentId: 'subagent-1' }
    )
  ])
  expect(handoff).toContain('Task list: [>] Root step]')
  expect(handoff).not.toContain('Child step')
})

it('does not fall back to an older Codex plan when a newer accepted TodoWrite input is clipped', async () => {
  const handoff = await providerHandoff([
    userPrompt('submission:p1', 1, 'Continue work.'),
    statusFrame('codex:t1:turn1:1', 2, 'codex', 'notification:turn/plan/updated', {
      plan: [{ step: 'Stale codex step', status: 'inProgress' }]
    }),
    {
      itemId: 'tool:todo-clipped',
      sequence: 3,
      revision: 1,
      observedAt: 3,
      body: {
        kind: 'tool-call',
        name: 'TodoWrite',
        callId: 'c-todo',
        state: 'completed',
        input: { todos: [{ content: `Clipped step ${'x'.repeat(70_000)}`, status: 'in_progress' }] }
      }
    }
  ])
  expect(handoff).not.toContain('Stale codex step')
  expect(handoff).not.toContain('[Current state of this chat')
  expect(handoff).toContain('[tool TodoWrite completed input preview]')
})
