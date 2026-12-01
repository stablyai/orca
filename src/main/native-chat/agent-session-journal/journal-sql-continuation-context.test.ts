import { afterEach, expect, it } from 'vitest'
import Database from '../../sqlite/sync-database'
import type { AgentJournalRenderItem } from '../../../shared/agent-session/journal/agent-session-journal-types'
import { refusedBeforeWrite } from '../../../shared/agent-session/lifecycle/stopping/agent-session-stopped-history'
import { classifyDispatchRejection } from '../../../shared/agent-session/requests/structured-agent-session-dispatch-rejection'
import { migrateJournalDomainSchema } from './journal-domain-schema'
import { writeJournalDomainCurrentItem } from './journal-domain-current-item'
import { runJournalTransaction } from './database/journal-database'
import { readJournalDomainContinuation } from './journal-sql-continuation-context'
import { setJournalStoredOutputWrites } from './journal-stored-output'

const target = { sessionId: 'chat', epoch: 'epoch' }
// Three UTF-8 bytes per character: the row passes 64 KiB in bytes, not in characters.
const INPUT = '漢'.repeat(18_000)
const OUTPUT = 'line of tool output\n'.repeat(2_000)

const tool: AgentJournalRenderItem = {
  itemId: 'tool',
  revision: 1,
  sequence: 10,
  observedAt: 1,
  body: {
    kind: 'tool-call',
    name: 'shell',
    callId: 'tool',
    input: { text: INPUT },
    state: 'completed',
    output: { head: OUTPUT, byteLength: OUTPUT.length, digest: 'd', truncated: false }
  }
}

function exportWith(writes: boolean) {
  setJournalStoredOutputWrites(writes)
  const db = new Database(':memory:')
  try {
    migrateJournalDomainSchema(db)
    db.prepare(`INSERT INTO journal_chat_state(session_id,workspace_id,epoch,last_sequence,highest_fence)
      VALUES('chat','workspace','epoch',10,1)`).run()
    runJournalTransaction(db, () =>
      writeJournalDomainCurrentItem(db, target, { item: tool, hidden: false, ownerFence: 1 })
    )
    const stored = db
      .prepare('SELECT octet_length(output_blob) IS NOT NULL AS stored FROM journal_items')
      .get()!.stored
    return {
      stored,
      read: readJournalDomainContinuation(db, target, { kind: 'continuation-context' })
    }
  } finally {
    db.close()
  }
}

afterEach(() => setJournalStoredOutputWrites(true))

it('cuts a compressed output in a hand-off export exactly as it cuts the same output inline', () => {
  const inline = exportWith(false)
  const compressed = exportWith(true)
  expect([inline.stored, compressed.stored]).toEqual([0, 1])
  expect(inline.read.kind === 'continuation-context' && inline.read.context.continued).toEqual([
    { index: 0, itemId: 'tool', revision: 1, field: 'output', bytes: OUTPUT.length }
  ])
  expect(compressed.read).toEqual(inline.read)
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

it('evicts oldest items at the reply budget boundary when projected submissions and envelope bytes are charged', () => {
  const db = new Database(':memory:')
  try {
    migrateJournalDomainSchema(db)
    const count = 64
    db.prepare(`INSERT INTO journal_chat_state(session_id,workspace_id,epoch,last_sequence,highest_fence)
      VALUES('chat','workspace','epoch',?,1)`).run(count + 1)
    const insertSubmission = db.prepare(`INSERT INTO journal_submission_attempts(
      session_id,epoch,message_id,attempt_sequence,attempt_index,current,item_id,ordinal,
      submitted_at,accepted_sequence,fingerprint,dispatch_state,dispatch_fence,payload_json
    ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
    const largeReason = `provider_write_failed: ${'r'.repeat(16 * 1024)}`
    const largeDetail = 'd'.repeat(16 * 1024)
    // Pad each item so all 65 items alone fit under 256 KiB, but items + projected submissions + envelope exceed 256 KiB.
    const messagePad = 'm'.repeat(3_700)
    runJournalTransaction(db, () => {
      for (let i = 1; i <= count; i++) {
        const messageId = `m-${i}`
        const itemId = `submission:${messageId}`
        writeJournalDomainCurrentItem(db, target, {
          item: {
            itemId,
            revision: 1,
            sequence: i,
            observedAt: i,
            body: {
              kind: 'message',
              role: 'user',
              blocks: [{ type: 'text', text: `msg ${i} ${messagePad}` }]
            }
          },
          hidden: false,
          ownerFence: 1
        })
        const isTyped = i % 2 === 0
        insertSubmission.run(
          'chat',
          'epoch',
          messageId,
          i,
          0,
          1,
          itemId,
          i,
          i,
          i,
          `fp-${i}`,
          'rejected',
          1,
          JSON.stringify({
            clientMessageId: messageId,
            fence: 1,
            payloadFingerprint: `fp-${i}`,
            dispatchState: 'rejected',
            providerItemId: null,
            reason: largeReason,
            ...(isTyped
              ? {
                  rejection: {
                    kind: 'cancelled',
                    neverReachedAgent: true,
                    detail: { text: largeDetail, audience: 'log' }
                  }
                }
              : {}),
            source: { kind: 'user' },
            submittedAt: i,
            resolvedAt: i
          })
        )
      }
      writeJournalDomainCurrentItem(db, target, {
        item: {
          itemId: 'assistant-final',
          revision: 1,
          sequence: count + 1,
          observedAt: count + 1,
          body: {
            kind: 'message',
            role: 'assistant',
            blocks: [{ type: 'text', text: 'Usable history survives' }]
          }
        },
        hidden: false,
        ownerFence: 1
      })
    })
    const maxReplyBytes = 256 * 1024
    const result = readJournalDomainContinuation(db, target, {
      kind: 'continuation-context',
      boundary: { beforeFence: 2, excludeSubmission: 'current', maxReplyBytes }
    })
    expect(result.kind).toBe('continuation-context')
    if (result.kind === 'continuation-context') {
      const completeReplyBytes = Buffer.byteLength(JSON.stringify(result), 'utf8')
      expect(completeReplyBytes).toBeLessThanOrEqual(maxReplyBytes)
      expect(result.context.truncated).toBe(true)
      expect(result.context.items.length).toBeLessThan(count + 1)
      expect(result.context.items.length).toBeGreaterThan(1)
      expect(result.context.items.at(-1)?.itemId).toBe('assistant-final')
      const legacySub = result.context.submissions.find(
        (s) => s.clientMessageId === `m-${count - 1}`
      )
      const typedSub = result.context.submissions.find((s) => s.clientMessageId === `m-${count}`)
      expect(legacySub).toBeDefined()
      expect(typedSub).toBeDefined()
      expect(classifyDispatchRejection(legacySub!)).toMatchObject({
        category: 'transport',
        kind: 'writeFailed'
      })
      expect(refusedBeforeWrite(legacySub!)).toBe(true)
      expect(classifyDispatchRejection(typedSub!)).toMatchObject({
        category: 'withdrawn',
        kind: 'cancelled'
      })
      expect(refusedBeforeWrite(typedSub!)).toBe(true)
      expect(legacySub!.reason!.length).toBeLessThanOrEqual(128)

      // Exact-sum boundary: setting maxReplyBytes to the raw sum of items + submissions (without
      // JSON separators or envelope) must evict at least one more item to keep the full reply <= budget.
      const rawPayloadSum =
        result.context.items.reduce(
          (sum, item) => sum + Buffer.byteLength(JSON.stringify(item), 'utf8'),
          0
        ) +
        result.context.submissions.reduce(
          (sum, sub) => sum + Buffer.byteLength(JSON.stringify(sub), 'utf8'),
          0
        )
      const tight = readJournalDomainContinuation(db, target, {
        kind: 'continuation-context',
        boundary: { beforeFence: 2, excludeSubmission: 'current', maxReplyBytes: rawPayloadSum }
      })
      expect(tight.kind).toBe('continuation-context')
      if (tight.kind === 'continuation-context') {
        expect(Buffer.byteLength(JSON.stringify(tight), 'utf8')).toBeLessThanOrEqual(rawPayloadSum)
        expect(tight.context.items.length).toBeLessThan(result.context.items.length)
      }
    }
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
