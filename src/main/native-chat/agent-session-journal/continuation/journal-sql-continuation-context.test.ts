import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import Database from '../../../sqlite/sync-database'
import type {
  AgentJournalRenderItem,
  AgentJournalSubmission
} from '#shared/agent-session/journal/agent-session-journal-types'
import { migrateJournalDomainSchema } from '../database/journal-domain-schema'
import { writeJournalDomainCurrentItem } from '../items/journal-domain-current-item'
import { runJournalTransaction } from '../database/journal-database'
import { readJournalDomainContinuation } from './journal-sql-continuation-context'
import {
  setJournalStoredOutputWrites,
  storeJournalItemOutput
} from '../output/journal-stored-output'
import {
  JOURNAL_DOMAIN_SUBMISSION_COLUMNS,
  journalDomainSubmissionColumns
} from '../submissions/journal-domain-submission-columns'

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

it('counts envelope, item owners, continued descriptors, and submissions against maxReplyBytes', () => {
  const db = new Database(':memory:')
  try {
    migrateJournalDomainSchema(db)
    const pairs = 20
    db.prepare(`INSERT INTO journal_chat_state(session_id,workspace_id,epoch,last_sequence,highest_fence)
      VALUES('chat','workspace','epoch',?,2)`).run(pairs * 2)
    const cols = JOURNAL_DOMAIN_SUBMISSION_COLUMNS
    const insertSub = db.prepare(`INSERT INTO journal_submission_attempts(
      session_id,epoch,message_id,attempt_sequence,attempt_index,current,
      item_id,ordinal,candidate,admitted_personal,payload_json,
      admission_body_json,admission_family_id,facts_json,${cols.join(',')}
    ) VALUES(${Array.from({ length: 14 + cols.length }, () => '?').join(',')})`)
    const storedTool = storeJournalItemOutput(
      makeTool('tool-template', 1, 'line\n'.repeat(16_000), { command: 'ls' })
    )
    if (!storedTool) {
      throw new Error('expected stored tool output')
    }
    const baseTool = JSON.parse(JSON.stringify(storedTool.item))
    const insertTool = db.prepare(`INSERT INTO journal_items(
      session_id,epoch,item_id,revision,sequence,sequence_index,ordinal,
      kind,lifecycle_state,hidden,context_clear,owner_fence,payload_json,output_blob
    ) VALUES('chat','epoch',?,1,?,0,?,'tool-call','completed',0,0,1,?,?)`)
    runJournalTransaction(db, () => {
      for (let i = 0; i < pairs; i++) {
        const msgSeq = i * 2 + 1
        const toolSeq = i * 2 + 2
        const clientMessageId = `msg-${String(i).padStart(3, '0')}-abcdef0123456789`
        const itemId = `submission:${clientMessageId}`
        const sub: AgentJournalSubmission = {
          clientMessageId,
          fence: 1,
          payloadFingerprint: 'a'.repeat(64),
          dispatchState: 'accepted',
          providerItemId: `provider-${i}`,
          reason: null,
          submittedAt: 1_700_000_000_000 + msgSeq,
          resolvedAt: 1_700_000_000_500 + msgSeq,
          submittedSequence: msgSeq,
          acceptedSequence: msgSeq,
          origin: 'client',
          source: { kind: 'user' },
          queuedMessageId: `queued-${String(i).padStart(3, '0')}`,
          options: { model: 'claude-opus-5-6', effort: 'medium', interactionMode: 'default' }
        }
        writeJournalDomainCurrentItem(db, target, {
          item: {
            itemId,
            revision: 0,
            sequence: msgSeq,
            observedAt: msgSeq,
            body: {
              kind: 'message',
              role: 'user',
              blocks: [{ type: 'text', text: 'ok' }],
              itemOwner: { botId: 'bot-owner-id', name: 'Coordinator' }
            }
          },
          hidden: false,
          ownerFence: 1
        })
        insertSub.run(
          target.sessionId,
          target.epoch,
          clientMessageId,
          msgSeq,
          0,
          1,
          itemId,
          i,
          0,
          1,
          JSON.stringify(sub),
          '{}',
          sub.queuedMessageId ?? null,
          '{}',
          ...journalDomainSubmissionColumns(sub, [])
        )
        const toolId = `tool-${String(i).padStart(3, '0')}`
        insertTool.run(
          toolId,
          toolSeq,
          toolSeq,
          JSON.stringify({
            ...baseTool,
            itemId: toolId,
            sequence: toolSeq,
            observedAt: toolSeq,
            body: { ...baseTool.body, callId: toolId }
          }),
          storedTool.blob
        )
      }
    })
    const maxReplyBytes = 8 * 1024
    for (const boundary of [
      { beforeFence: 2, excludeSubmission: 'current', maxReplyBytes },
      {
        beforeFence: 2,
        excludeSubmission: 'current',
        maxReplyBytes,
        excludeStatus: true as const,
        maxScanRows: 256,
        fillEarlierMessages: true as const
      }
    ]) {
      const result = readJournalDomainContinuation(db, target, {
        kind: 'continuation-context',
        boundary
      })
      expect(result.kind).toBe('continuation-context')
      if (result.kind !== 'continuation-context') {
        continue
      }
      expect(Buffer.byteLength(JSON.stringify(result), 'utf8')).toBeLessThanOrEqual(maxReplyBytes)
      expect(result.context.truncated).toBe(true)
      expect(result.context.items.length).toBeGreaterThan(0)
      expect(result.context.submissions.length).toBeGreaterThan(0)
      expect(result.context.continued.length).toBeGreaterThan(0)
      for (const part of result.context.continued) {
        expect(result.context.items[part.index]?.itemId).toBe(part.itemId)
      }
      const itemIds = new Set(result.context.items.map((item) => item.itemId))
      for (const submission of result.context.submissions) {
        expect(itemIds.has(`submission:${submission.clientMessageId}`)).toBe(true)
      }
    }
  } finally {
    db.close()
  }
})
