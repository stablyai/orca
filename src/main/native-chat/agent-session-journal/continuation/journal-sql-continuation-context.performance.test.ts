// PR #54026 — Bounded continuation-context hydration contract: exporting a chat with N (256) or
// 10N (2,560) compressed 1 MiB stored tool outputs must not inflate full blobs or serialize full
// items, and legacy markers without jsonBytes must stop decompression at the inline bound.
import type * as Zlib from 'node:zlib'
import { afterEach, describe, expect, it, vi } from 'vitest'
import Database from '../../../sqlite/sync-database'
import type { AgentJournalRenderItem } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { writeJournalDomainCurrentItem } from '../items/journal-domain-current-item'
import { runJournalTransaction } from '../database/journal-database'
import { migrateJournalDomainSchema } from '../database/journal-domain-schema'
import { readJournalDomainContinuation } from './journal-sql-continuation-context'
import { settleJournalLazyOutputs, storeJournalItemOutput } from '../output/journal-stored-output'

const metrics = vi.hoisted(() => ({
  calls: 0,
  decompressedBytes: 0,
  compressedBytes: 0,
  maxObservedLimit: 0
}))

vi.mock('node:zlib', async (load) => {
  const actual = await load<typeof Zlib>()
  return {
    ...actual,
    zstdDecompressSync: (...args: Parameters<typeof actual.zstdDecompressSync>) => {
      metrics.calls++
      metrics.compressedBytes += Buffer.byteLength(args[0])
      const limit = args[1]?.maxOutputLength
      if (typeof limit === 'number' && limit > metrics.maxObservedLimit) {
        metrics.maxObservedLimit = limit
      }
      const out = actual.zstdDecompressSync(...args)
      metrics.decompressedBytes += out.byteLength
      return out
    }
  }
})

const TARGET = { sessionId: 'chat-perf', epoch: 'epoch-1' }
const ONE_MIB = 1024 * 1024
const START = 'START-MARKER '.repeat(40)
const END = ' END-MARKER'.repeat(40)
const ONE_MIB_OUTPUT =
  START +
  'tool output payload line\n'.repeat(44_000).slice(0, ONE_MIB - START.length - END.length) +
  END
const EXPECTED_EXCERPT = ''

function seedCompressedOutputs(
  count: number,
  options: {
    output?: string
    legacyTruncatedWithoutJsonBytes?: boolean
    inputText?: string
    diffs?: 'last' | 'all'
  } = {}
): Database.Database {
  const output = options.output ?? ONE_MIB_OUTPUT
  const legacy = options.legacyTruncatedWithoutJsonBytes ?? false
  const db = new Database(':memory:')
  migrateJournalDomainSchema(db)
  db.prepare(`INSERT INTO journal_chat_state(session_id,workspace_id,epoch,last_sequence,highest_fence)
    VALUES(?,?,?,?,1)`).run(TARGET.sessionId, 'workspace-perf', TARGET.epoch, count)

  const template: AgentJournalRenderItem = {
    itemId: 'tool-0',
    revision: 1,
    sequence: 1,
    observedAt: 1,
    body: {
      kind: 'tool-call',
      name: 'shell',
      callId: 'tool-0',
      input: options.inputText ? { text: options.inputText } : { command: 'cat big.log' },
      state: 'completed',
      output: {
        head: output,
        byteLength: Buffer.byteLength(output, 'utf8'),
        digest: 'sha256:one-mib',
        truncated: legacy
      }
    }
  }
  const stored = storeJournalItemOutput(template)
  if (!stored) {
    throw new Error('expected output to store compressed')
  }
  const basePayload = JSON.parse(JSON.stringify(stored.item))
  const diff = options.diffs
    ? storeJournalItemOutput({
        ...template,
        body: {
          kind: 'diff',
          path: 'file.ts',
          patch: {
            head: output.replaceAll('START-MARKER', 'PATCH-MARKER'),
            byteLength: Buffer.byteLength(output),
            digest: 'sha256:diff',
            truncated: false
          }
        }
      })
    : null
  if (options.diffs && !diff) {
    throw new Error('expected patch to store compressed')
  }
  if (legacy) {
    basePayload.body.output.stored = { truncated: true }
  }

  const insert = db.prepare(`INSERT INTO journal_items(
    session_id, epoch, item_id, revision, sequence, sequence_index, ordinal,
    kind, lifecycle_state, hidden, context_clear, owner_fence, payload_json, output_blob
  ) VALUES(?, ?, ?, 1, ?, 0, ?, ?, 'completed', 0, 0, 1, ?, ?)`)

  runJournalTransaction(db, () => {
    for (let i = 0; i < count; i++) {
      const itemId = `tool-${i}`
      const patch = options.diffs === 'all' || i === count - 1 ? diff : null
      const payload = {
        ...(patch?.item ?? basePayload),
        itemId,
        sequence: i + 1,
        observedAt: i + 1,
        body: patch?.item.body ?? { ...basePayload.body, callId: itemId }
      }
      insert.run(
        TARGET.sessionId,
        TARGET.epoch,
        itemId,
        i + 1,
        i + 1,
        payload.body.kind,
        JSON.stringify(payload),
        patch?.blob ?? stored.blob
      )
    }
  })
  return db
}

function insertSmallToolTail(db: Database.Database, startSeq: number, count: number): void {
  const insertTool = db.prepare(`INSERT INTO journal_items(
    session_id, epoch, item_id, revision, sequence, sequence_index, ordinal,
    kind, lifecycle_state, hidden, context_clear, owner_fence, payload_json
  ) VALUES(?, ?, ?, 1, ?, 0, ?, 'tool-call', 'completed', 0, 0, 1, ?)`)
  for (let i = 0; i < count; i++) {
    const seq = startSeq + i
    const itemId = `tool-${i}`
    insertTool.run(
      TARGET.sessionId,
      TARGET.epoch,
      itemId,
      seq,
      seq,
      JSON.stringify({
        itemId,
        revision: 1,
        sequence: seq,
        observedAt: seq,
        body: {
          kind: 'tool-call',
          name: 'shell',
          callId: itemId,
          input: { command: `step-${i}` },
          state: 'completed',
          output: { head: 'ok', byteLength: 2, digest: `d-${i}`, truncated: false }
        }
      })
    )
  }
}

afterEach(() => {
  metrics.calls = 0
  metrics.decompressedBytes = 0
  metrics.compressedBytes = 0
  metrics.maxObservedLimit = 0
  vi.restoreAllMocks()
})

describe('continuation context bounded stored-blob hydration performance contract', () => {
  it('decompresses zero bytes and skips whole-item stringify for N (256 x 1 MiB) and 10N (2,560 x 1 MiB) outputs', () => {
    for (const count of [256, 2_560]) {
      const db = seedCompressedOutputs(count, { inputText: 'i'.repeat(16 * 1024) })
      try {
        metrics.calls = 0
        metrics.decompressedBytes = 0
        const stringifySpy = vi.spyOn(JSON, 'stringify')

        const result = readJournalDomainContinuation(db, TARGET, { kind: 'continuation-context' })
        settleJournalLazyOutputs(result)

        const wholeItemStringifies = stringifySpy.mock.calls.filter(
          ([value]) => typeof value === 'object' && value !== null && 'itemId' in value
        ).length

        expect(result.kind).toBe('continuation-context')
        if (result.kind !== 'continuation-context') {
          return
        }
        expect(result.context.items).toHaveLength(count)
        expect(result.context.continued).toHaveLength(count)
        // Must not inflate 256 MiB / 2.5 GiB of compressed blobs or stringify full items.
        expect(metrics.calls).toBe(0)
        expect(metrics.decompressedBytes).toBe(0)
        expect(wholeItemStringifies).toBe(0)
        expect(result.context.continued[0]).toEqual({
          index: 0,
          itemId: 'tool-0',
          revision: 1,
          field: 'output',
          bytes: ONE_MIB
        })
        expect(result.context.continued[count - 1]).toEqual({
          index: count - 1,
          itemId: `tool-${count - 1}`,
          revision: 1,
          field: 'output',
          bytes: ONE_MIB
        })
        const first = result.context.items[0]!
        expect(first.body.kind === 'tool-call' && first.body.output?.head).toBe(EXPECTED_EXCERPT)
      } finally {
        vi.restoreAllMocks()
        db.close()
      }
    }
  })

  // PR #54821: A compressed tool tail could crowd out the latest prompt and reply.
  it('recovers earlier user prompt and assistant prose behind N (1,000) and 10N (10,000) compressed 1 MiB tool-call tail rows with O(1) bounded reads and zero blob decompression', () => {
    const counts = [1_000, 10_000] as const
    const observedItemCounts: number[] = []
    for (const tailCount of counts) {
      const db = new Database(':memory:')
      try {
        migrateJournalDomainSchema(db)
        const totalSequence = tailCount + 2
        db.prepare(`INSERT INTO journal_chat_state(session_id,workspace_id,epoch,last_sequence,highest_fence)
          VALUES(?,?,?,?,1)`).run(TARGET.sessionId, 'workspace-perf', TARGET.epoch, totalSequence)

        const userPrompt: AgentJournalRenderItem = {
          itemId: 'submission:m-origin',
          revision: 1,
          sequence: 1,
          observedAt: 1,
          body: {
            kind: 'message',
            role: 'user',
            blocks: [{ type: 'text', text: 'Fix the race in continuation fallback.' }]
          }
        }
        const assistantProse: AgentJournalRenderItem = {
          itemId: 'assistant-origin',
          revision: 1,
          sequence: 2,
          observedAt: 2,
          body: {
            kind: 'message',
            role: 'assistant',
            blocks: [{ type: 'text', text: 'Found it — auditing the tool-heavy tail now.' }]
          }
        }
        const template: AgentJournalRenderItem = {
          itemId: 'tool-0',
          revision: 1,
          sequence: 3,
          observedAt: 3,
          body: {
            kind: 'tool-call',
            name: 'shell',
            callId: 'tool-0',
            input: { command: 'cat big.log' },
            state: 'completed',
            output: {
              head: ONE_MIB_OUTPUT,
              byteLength: Buffer.byteLength(ONE_MIB_OUTPUT, 'utf8'),
              digest: 'sha256:one-mib',
              truncated: false
            }
          }
        }
        const stored = storeJournalItemOutput(template)
        if (!stored) {
          throw new Error('expected output to store compressed')
        }
        const basePayload = JSON.parse(JSON.stringify(stored.item))
        const insertTool = db.prepare(`INSERT INTO journal_items(
          session_id, epoch, item_id, revision, sequence, sequence_index, ordinal,
          kind, lifecycle_state, hidden, context_clear, owner_fence, payload_json, output_blob
        ) VALUES(?, ?, ?, 1, ?, 0, ?, 'tool-call', 'completed', 0, 0, 1, ?, ?)`)

        runJournalTransaction(db, () => {
          writeJournalDomainCurrentItem(db, TARGET, {
            item: userPrompt,
            hidden: false,
            ownerFence: 1
          })
          writeJournalDomainCurrentItem(db, TARGET, {
            item: assistantProse,
            hidden: false,
            ownerFence: 1
          })
          for (let i = 0; i < tailCount; i++) {
            const seq = i + 3
            const itemId = `tool-${i}`
            const payload = {
              ...basePayload,
              itemId,
              sequence: seq,
              observedAt: seq,
              body: { ...basePayload.body, callId: itemId }
            }
            insertTool.run(
              TARGET.sessionId,
              TARGET.epoch,
              itemId,
              seq,
              seq,
              JSON.stringify(payload),
              stored.blob
            )
          }
        })

        metrics.calls = 0
        metrics.decompressedBytes = 0
        const maxReplyBytes = 128 * 1024
        const result = readJournalDomainContinuation(db, TARGET, {
          kind: 'continuation-context',
          boundary: {
            beforeFence: 2,
            excludeSubmission: 'current',
            maxReplyBytes,
            excludeStatus: true,
            maxScanRows: 256
          }
        })
        settleJournalLazyOutputs(result)

        expect(result.kind).toBe('continuation-context')
        if (result.kind !== 'continuation-context') {
          return
        }
        expect(result.context.truncated).toBe(true)
        expect(result.context.items[0]?.itemId).toBe('submission:m-origin')
        expect(result.context.items[1]?.itemId).toBe('assistant-origin')
        expect(result.context.items.at(-1)?.itemId).toBe(`tool-${tailCount - 1}`)
        expect(result.context.continued.length).toBeGreaterThan(0)
        for (const part of result.context.continued) {
          expect(result.context.items[part.index]?.itemId).toBe(part.itemId)
        }
        expect(metrics.calls).toBe(0)
        expect(metrics.decompressedBytes).toBe(0)
        expect(Buffer.byteLength(JSON.stringify(result.context.items), 'utf8')).toBeLessThanOrEqual(
          maxReplyBytes
        )
        observedItemCounts.push(result.context.items.length)
      } finally {
        db.close()
      }
    }
    // Selected item count stays O(budget) and does not scale 10x between 1k and 10k tail rows.
    expect(observedItemCounts[1]).toBe(observedItemCounts[0])
  })

  // PR #54821: Oversized saved blocks could send image bytes and nested keys to JavaScript.
  it('bounds SQL values and JavaScript parsing for N and 10N oversized message blocks', () => {
    const observedBytes: number[] = []
    for (const imageBytes of [2 * 1024 * 1024, 20 * 1024 * 1024]) {
      const db = new Database(':memory:')
      try {
        migrateJournalDomainSchema(db)
        const tailCount = 300
        db.prepare(`INSERT INTO journal_chat_state(session_id,workspace_id,epoch,last_sequence,highest_fence)
          VALUES(?,?,?,?,1)`).run(TARGET.sessionId, 'workspace-perf', TARGET.epoch, 2 + tailCount)
        runJournalTransaction(db, () => {
          writeJournalDomainCurrentItem(db, TARGET, {
            item: {
              itemId: 'submission:m-origin',
              revision: 1,
              sequence: 1,
              observedAt: 1,
              body: {
                kind: 'message',
                role: 'user',
                blocks: [{ type: 'text', text: 'Inspect the screenshot and summarize.' }]
              }
            },
            hidden: false,
            ownerFence: 1
          })
          writeJournalDomainCurrentItem(db, TARGET, {
            item: {
              itemId: 'assistant-with-image',
              revision: 1,
              sequence: 2,
              observedAt: 2,
              body: {
                kind: 'message',
                role: 'assistant',
                blocks: [
                  ...Array.from({ length: imageBytes / 2_048 }, () => ({
                    type: 'text' as const,
                    text: ' '
                  })),
                  { type: 'text', text: 'Summary: the layout overflow is in sidebar.tsx.' },
                  { type: 'tool-call', name: 'inspect', input: { ['k'.repeat(imageBytes)]: 1 } },
                  { type: 'image-ref', url: `data:image/png;base64,${'A'.repeat(imageBytes)}` }
                ]
              }
            },
            hidden: false,
            ownerFence: 1
          })
          insertSmallToolTail(db, 3, tailCount)
        })

        let parsedAssistantBytes = 0
        let sqlBlockBytes = 0
        const prepare = db.prepare.bind(db)
        vi.spyOn(db, 'prepare').mockImplementation((sql) => {
          const statement = prepare(sql)
          if (sql.includes('jsonb_each(')) {
            const iterate = statement.iterate.bind(statement)
            vi.spyOn(statement, 'iterate').mockImplementation(function* (...params) {
              for (const row of iterate(...params)) {
                for (const value of Object.values(row)) {
                  if (typeof value === 'string') {
                    sqlBlockBytes += Buffer.byteLength(value)
                  }
                }
                yield row
              }
            })
          }
          return statement
        })
        const realParse = JSON.parse
        vi.spyOn(JSON, 'parse').mockImplementation((text, reviver) => {
          if (
            typeof text === 'string' &&
            (text.includes('assistant-with-image') ||
              text.startsWith('{"type":"text"') ||
              text.includes('data:image/png'))
          ) {
            parsedAssistantBytes += Buffer.byteLength(text, 'utf8')
          }
          return realParse(text, reviver)
        })

        const result = readJournalDomainContinuation(db, TARGET, {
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
        const assistant = result.context.items.find(
          (item) => item.itemId === 'assistant-with-image'
        )
        expect(assistant?.body.kind).toBe('message')
        if (assistant?.body.kind === 'message') {
          expect(assistant.body.blocks).toEqual([
            { type: 'text', text: 'Summary: the layout overflow is in sidebar.tsx.' }
          ])
        }
        expect(parsedAssistantBytes).toBeLessThan(4 * 1024)
        expect(sqlBlockBytes).toBeLessThan(4 * 1024)
        observedBytes.push(parsedAssistantBytes)
      } finally {
        vi.restoreAllMocks()
        db.close()
      }
    }
    expect(observedBytes[1]).toBe(observedBytes[0])
  })
})
