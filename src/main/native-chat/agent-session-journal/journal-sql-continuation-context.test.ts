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

it('falls back to the inline preview on spill when a stored blob is corrupt', () => {
  const tool = makeTool('corrupt', 10, OUTPUT)
  const db = openDb([tool], true)
  const dir = mkdtempSync(join(tmpdir(), 'continuation-spill-corrupt-'))
  try {
    db.prepare('UPDATE journal_items SET output_blob=? WHERE item_id=?').run(
      Buffer.from([1, 0, 0, 0]),
      'corrupt'
    )
    const spillPath = join(dir, 'corrupt.spill')
    const expectedPreview = `${OUTPUT.slice(0, 512)}\n…\n${OUTPUT.slice(-512)}`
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

it('recovers earlier user prompts and assistant prose behind a tool-heavy tail exceeding maxScanRows', () => {
  const userPrompt: AgentJournalRenderItem = {
    itemId: 'submission:m-1',
    revision: 1,
    sequence: 1,
    observedAt: 1,
    body: {
      kind: 'message',
      role: 'user',
      blocks: [{ type: 'text', text: 'Investigate the checkout race condition' }]
    }
  }
  const assistantProse: AgentJournalRenderItem = {
    itemId: 'assistant-1',
    revision: 1,
    sequence: 2,
    observedAt: 2,
    body: {
      kind: 'message',
      role: 'assistant',
      blocks: [{ type: 'text', text: 'I found the lock ordering bug in payment.ts.' }]
    }
  }
  const tools = Array.from({ length: 300 }, (_, i) =>
    makeTool(`tool-${i + 1}`, i + 3, 'ok', { command: `step ${i + 1}` })
  )
  const db = openDb([userPrompt, assistantProse, ...tools], false)
  try {
    const result = readJournalDomainContinuation(db, target, {
      kind: 'continuation-context',
      boundary: {
        beforeFence: 2,
        excludeSubmission: 'current',
        maxReplyBytes: 128 * 1024,
        excludeStatus: true,
        maxScanRows: 256
      }
    })
    expect(result.kind).toBe('continuation-context')
    if (result.kind !== 'continuation-context') {
      return
    }
    expect(result.context.truncated).toBe(true)
    const ids = result.context.items.map((item) => item.itemId)
    expect(ids[0]).toBe('submission:m-1')
    expect(ids[1]).toBe('assistant-1')
    expect(ids.at(-1)).toBe('tool-300')
    expect(Buffer.byteLength(JSON.stringify(result.context.items), 'utf8')).toBeLessThanOrEqual(
      128 * 1024
    )
  } finally {
    db.close()
  }
})

it('recovers earlier user prompts and assistant prose when fewer than maxScanRows large tool calls exhaust maxReplyBytes', () => {
  const userPrompt: AgentJournalRenderItem = {
    itemId: 'submission:m-1',
    revision: 1,
    sequence: 1,
    observedAt: 1,
    body: {
      kind: 'message',
      role: 'user',
      blocks: [{ type: 'text', text: 'Original user request before large tools' }]
    }
  }
  const assistantProse: AgentJournalRenderItem = {
    itemId: 'assistant-1',
    revision: 1,
    sequence: 2,
    observedAt: 2,
    body: {
      kind: 'message',
      role: 'assistant',
      blocks: [{ type: 'text', text: 'Initial assistant analysis before running tools' }]
    }
  }
  const tools = Array.from({ length: 20 }, (_, i) =>
    makeTool(`big-tool-${i + 1}`, i + 3, 'o'.repeat(4_000), { payload: 'x'.repeat(12_000) })
  )
  const db = openDb([userPrompt, assistantProse, ...tools], false)
  try {
    const maxReplyBytes = 64 * 1024
    const result = readJournalDomainContinuation(db, target, {
      kind: 'continuation-context',
      boundary: {
        beforeFence: 2,
        excludeSubmission: 'current',
        maxReplyBytes,
        excludeStatus: true,
        maxScanRows: 256
      }
    })
    expect(result.kind).toBe('continuation-context')
    if (result.kind !== 'continuation-context') {
      return
    }
    expect(result.context.truncated).toBe(true)
    const ids = result.context.items.map((item) => item.itemId)
    expect(ids).toContain('submission:m-1')
    expect(ids).toContain('assistant-1')
    expect(ids[0]).toBe('submission:m-1')
    expect(ids[1]).toBe('assistant-1')
    expect(ids.at(-1)).toBe('big-tool-20')
    expect(Buffer.byteLength(JSON.stringify(result.context.items), 'utf8')).toBeLessThanOrEqual(
      maxReplyBytes
    )
  } finally {
    db.close()
  }
})

it('recovers an earlier user prompt behind 300 tool calls even when final assistant prose is at the tail', () => {
  const userPrompt: AgentJournalRenderItem = {
    itemId: 'submission:m-1',
    revision: 1,
    sequence: 1,
    observedAt: 1,
    body: {
      kind: 'message',
      role: 'user',
      blocks: [{ type: 'text', text: 'Refactor the auth middleware' }]
    }
  }
  const tools = Array.from({ length: 300 }, (_, i) =>
    makeTool(`tool-${i + 1}`, i + 2, 'ok', { command: `step ${i + 1}` })
  )
  const finalAssistant: AgentJournalRenderItem = {
    itemId: 'assistant-final',
    revision: 1,
    sequence: 302,
    observedAt: 302,
    body: {
      kind: 'message',
      role: 'assistant',
      blocks: [{ type: 'text', text: 'Refactor complete and verified.' }]
    }
  }
  const db = openDb([userPrompt, ...tools, finalAssistant], false)
  try {
    const result = readJournalDomainContinuation(db, target, {
      kind: 'continuation-context',
      boundary: {
        beforeFence: 2,
        excludeSubmission: 'current',
        maxReplyBytes: 128 * 1024,
        excludeStatus: true,
        maxScanRows: 256
      }
    })
    expect(result.kind).toBe('continuation-context')
    if (result.kind !== 'continuation-context') {
      return
    }
    const ids = result.context.items.map((item) => item.itemId)
    expect(ids[0]).toBe('submission:m-1')
    expect(ids.at(-1)).toBe('assistant-final')
  } finally {
    db.close()
  }
})

it('detects imported user-prompt history behind a tool-heavy tail on checkHistoryOnly', () => {
  const userPrompt: AgentJournalRenderItem = {
    itemId: 'imported-user-1',
    revision: 1,
    sequence: 1,
    observedAt: 1,
    body: {
      kind: 'message',
      role: 'user',
      blocks: [{ type: 'text', text: 'Imported prompt without submission attempt' }]
    }
  }
  const tools = Array.from({ length: 100 }, (_, i) =>
    makeTool(`tool-${i + 1}`, i + 2, 'ok', { command: `step ${i + 1}` })
  )
  const db = openDb([userPrompt, ...tools], false)
  try {
    const result = readJournalDomainContinuation(db, target, {
      kind: 'continuation-context',
      boundary: {
        beforeFence: 2,
        excludeSubmission: '',
        checkHistoryOnly: true
      }
    })
    expect(result.kind).toBe('continuation-context')
    if (result.kind === 'continuation-context') {
      expect(result.context.hasConversationHistory).toBe(true)
    }
  } finally {
    db.close()
  }
})

it('preserves the user prompt when 16 large assistant prose messages precede a tool-heavy tail', () => {
  const userPrompt: AgentJournalRenderItem = {
    itemId: 'submission:m-1',
    revision: 1,
    sequence: 1,
    observedAt: 1,
    body: {
      kind: 'message',
      role: 'user',
      blocks: [{ type: 'text', text: 'Audit the billing retry loop and explain all caps.' }]
    }
  }
  const proseMessages: AgentJournalRenderItem[] = Array.from({ length: 16 }, (_, i) => ({
    itemId: `assistant-${i + 1}`,
    revision: 1,
    sequence: i + 2,
    observedAt: i + 2,
    body: {
      kind: 'message',
      role: 'assistant',
      blocks: [{ type: 'text', text: `Report ${i + 1}: ${'a'.repeat(10_000)}` }]
    }
  }))
  const tools = Array.from({ length: 300 }, (_, i) =>
    makeTool(`tool-${i + 1}`, i + 18, 'ok', { command: `step ${i + 1}` })
  )
  const db = openDb([userPrompt, ...proseMessages, ...tools], false)
  try {
    const maxReplyBytes = 128 * 1024
    const result = readJournalDomainContinuation(db, target, {
      kind: 'continuation-context',
      boundary: {
        beforeFence: 2,
        excludeSubmission: 'current',
        maxReplyBytes,
        excludeStatus: true,
        maxScanRows: 256
      }
    })
    expect(result.kind).toBe('continuation-context')
    if (result.kind !== 'continuation-context') {
      return
    }
    const ids = result.context.items.map((item) => item.itemId)
    expect(ids[0]).toBe('submission:m-1')
    expect(ids).toContain('assistant-16')
    expect(Buffer.byteLength(JSON.stringify(result.context.items), 'utf8')).toBeLessThanOrEqual(
      maxReplyBytes
    )
  } finally {
    db.close()
  }
})
