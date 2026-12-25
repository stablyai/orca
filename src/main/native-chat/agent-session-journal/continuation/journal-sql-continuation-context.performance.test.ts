// PR #54026 — Bounded continuation-context hydration contract: exporting a chat with N (256) or
// 10N (2,560) compressed 1 MiB stored tool outputs must not inflate full blobs or serialize full
// items, and legacy markers without jsonBytes must stop decompression at the inline bound.
import type * as Zlib from 'node:zlib'
import { createHash } from 'node:crypto'
import { afterEach, describe, expect, it, vi } from 'vitest'
import Database from '../../../sqlite/sync-database'
import type { AgentJournalRenderItem } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { writeJournalDomainCurrentItem } from '../items/journal-domain-current-item'
import { runJournalTransaction } from '../database/journal-database'
import { migrateJournalDomainSchema } from '../database/journal-domain-schema'
import { readJournalDomainContinuation } from './journal-sql-continuation-context'
import { settleJournalLazyOutputs, storeJournalItemOutput } from '../output/journal-stored-output'
import { journalSqlReads } from '../journal-sql-reads'
import { readJournalSqlPoint } from '../journal-sql-point-read'
import { buildStructuredAgentSessionProviderHandoffText } from '../../agent-session-wire/operations/structured-agent-session-provider-handoff'
import { readReplacementCatchUp } from '../../agent-session-wire/structured-agent-session-replacement-catch-up'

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

function handoffSends(db: Database.Database) {
  const reads = journalSqlReads(
    { point: async (request) => readJournalSqlPoint(db, request) },
    TARGET.sessionId
  )
  const journal = { reads, stateDirectory: '' }
  return [
    () => buildStructuredAgentSessionProviderHandoffText(journal, 'current', 2),
    async () =>
      (
        await readReplacementCatchUp(journal, {
          sessionId: TARGET.sessionId,
          wslDistro: null,
          linkId: 'replacement',
          beforeFence: 2,
          submissionId: 'current'
        })
      )?.text
  ]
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

  it('caps decompression per row for legacy 1 MiB blobs lacking jsonBytes metadata', () => {
    const count = 32
    const db = seedCompressedOutputs(count, { legacyTruncatedWithoutJsonBytes: true })
    try {
      metrics.calls = 0
      metrics.decompressedBytes = 0
      metrics.maxObservedLimit = 0
      const result = readJournalDomainContinuation(db, TARGET, { kind: 'continuation-context' })
      settleJournalLazyOutputs(result)

      expect(result.kind).toBe('continuation-context')
      if (result.kind !== 'continuation-context') {
        return
      }
      expect(result.context.items).toHaveLength(count)
      expect(result.context.continued).toHaveLength(count)
      // Every bounded attempt stops at <= 192 KiB + 2 (ERR_BUFFER_TOO_LARGE) and never inflates 1 MiB.
      expect(metrics.calls).toBe(count)
      expect(metrics.maxObservedLimit).toBeLessThanOrEqual(32 * 1024 * 6 + 2)
      expect(metrics.decompressedBytes).toBe(0)
    } finally {
      db.close()
    }
  })

  // PR #55262: Guard single-block excerpt decoding in both send paths as history grows.
  it('only decodes one block per selected excerpt at N and 10N for both send paths', async () => {
    expect(ONE_MIB_OUTPUT).toHaveLength(ONE_MIB)
    expect(ONE_MIB_OUTPUT.endsWith('END-MARKER')).toBe(true)
    for (const count of [32, 320]) {
      const db = seedCompressedOutputs(count, { diffs: 'last' })
      try {
        for (const send of handoffSends(db)) {
          metrics.calls = 0
          metrics.decompressedBytes = 0
          metrics.compressedBytes = 0
          metrics.maxObservedLimit = 0
          const handoff = await send()
          expect(handoff).toContain('START-MARKER')
          expect(handoff).toContain('PATCH-MARKER')
          expect(handoff).not.toContain('END-MARKER')
          expect(handoff).not.toContain('transcript saved')
          expect(metrics.calls).toBe(32)
          expect(metrics.decompressedBytes).toBe(32 * 128 * 1024)
          expect(metrics.compressedBytes).toBeLessThan(32 * 512)
          expect(metrics.maxObservedLimit).toBe(128 * 1024)
        }
      } finally {
        db.close()
      }
    }
  })

  // PR #55262: Guard the cumulative SQLite BLOB budget and byte-count fallback in both send paths.
  it('loads only the newest of 32 large compressed diffs and summarizes skipped results', async () => {
    const random = createHash('shake256', { outputLength: 1_572_864 })
      .update('stored diff materialization contract')
      .digest('base64')
    const marker = 'START-MARKER'
    const output = `${marker}${random.slice(marker.length)}`
    const db = seedCompressedOutputs(32, { output, diffs: 'all' })
    try {
      const prepare = db.prepare.bind(db)
      const sizes = prepare('SELECT octet_length(output_blob) AS bytes FROM journal_items').all()
      const bytes = Number(sizes[0].bytes)
      expect(sizes).toHaveLength(32)
      expect(sizes.every((row) => row.bytes === bytes)).toBe(true)
      expect(bytes).toBeGreaterThan(1_500_000)
      expect(bytes).toBeLessThan(2 * ONE_MIB)
      const loads: { itemId: string; bytes: number }[] = []
      db.function('measure_loaded_blob', (blob, itemId) => {
        if (!(blob instanceof Uint8Array) || typeof itemId !== 'string') {
          throw new Error('expected a journal BLOB and item ID')
        }
        loads.push({ itemId, bytes: blob.byteLength })
        return blob
      })
      // Measure the full BLOB passed into SQLite's substring, before SQLite returns a prefix.
      const statements = vi
        .spyOn(db, 'prepare')
        .mockImplementation((sql) =>
          prepare(
            sql
              .replaceAll('substr(output_blob,', 'substr(measure_loaded_blob(output_blob,item_id),')
              .replaceAll(
                'ELSE output_blob END',
                'ELSE measure_loaded_blob(output_blob,item_id) END'
              )
          )
        )
      for (const send of handoffSends(db)) {
        loads.length = 0
        const handoff = await send()
        expect(loads).toEqual([{ itemId: 'tool-31', bytes }])
        expect(handoff).toContain('[tool result] call=tool-31 PATCH-MARKER')
        expect(handoff).toContain('[tool result] call=tool-30 … (2097152 bytes)')
      }
      const [metadata] = statements.mock.calls.find(([sql]) =>
        sql.startsWith('SELECT octet_length(output_blob)')
      )!
      const outputColumn = prepare(
        "SELECT cid FROM pragma_table_info('journal_items') WHERE name='output_blob'"
      ).get()?.cid
      const bytecode = prepare(`EXPLAIN ${metadata}`).all(
        TARGET.sessionId,
        TARGET.epoch,
        'tool-30',
        1,
        'diff'
      )
      expect(
        bytecode.filter((op) => op.opcode === 'Column' && op.p2 === outputColumn).map((op) => op.p5)
      ).toEqual([192])
    } finally {
      vi.restoreAllMocks()
      db.close()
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

  // PR #54821: The fallback could materialize more message text than handoff could use.
  it('bounds fallback SQL payload materialization to O(budget) across 2 MiB and 20 MiB multi-block assistant history', () => {
    const observedFallbackBytes: number[] = []
    for (const blocksPerMessage of [8, 80]) {
      const db = new Database(':memory:')
      try {
        migrateJournalDomainSchema(db)
        const tailCount = 1_000
        const proseCount = 16
        db.prepare(`INSERT INTO journal_chat_state(session_id,workspace_id,epoch,last_sequence,highest_fence)
          VALUES(?,?,?,?,1)`).run(
          TARGET.sessionId,
          'workspace-perf',
          TARGET.epoch,
          1 + proseCount + tailCount
        )
        const blockText = 'm'.repeat(16 * 1024)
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
                blocks: [{ type: 'text', text: 'Explain the multi-block history bound.' }]
              }
            },
            hidden: false,
            ownerFence: 1
          })
          for (let i = 0; i < proseCount; i++) {
            writeJournalDomainCurrentItem(db, TARGET, {
              item: {
                itemId: `assistant-multi-${i}`,
                revision: 1,
                sequence: 2 + i,
                observedAt: 2 + i,
                body: {
                  kind: 'message',
                  role: 'assistant',
                  blocks: Array.from({ length: blocksPerMessage }, (_, b) => ({
                    type: 'text' as const,
                    text: `p${i}-b${b}:${blockText}`
                  }))
                }
              },
              hidden: false,
              ownerFence: 1
            })
          }
          insertSmallToolTail(db, 2 + proseCount, tailCount)
        })

        let fallbackPayloadBytes = 0
        const realParse = JSON.parse
        vi.spyOn(JSON, 'parse').mockImplementation((text, reviver) => {
          if (
            typeof text === 'string' &&
            (text.includes('assistant-multi-') || text.startsWith('{"type":"text"'))
          ) {
            fallbackPayloadBytes += Buffer.byteLength(text, 'utf8')
          }
          return realParse(text, reviver)
        })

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
        expect(result.kind).toBe('continuation-context')
        if (result.kind !== 'continuation-context') {
          return
        }
        expect(result.context.items[0]?.itemId).toBe('submission:m-origin')
        expect(result.context.items.some((item) => item.itemId === 'assistant-multi-15')).toBe(true)
        // Must stay strictly O(budget) regardless of 2 MiB vs 20 MiB stored assistant history.
        expect(fallbackPayloadBytes).toBeLessThanOrEqual(256 * 1024)
        observedFallbackBytes.push(fallbackPayloadBytes)
      } finally {
        vi.restoreAllMocks()
        db.close()
      }
    }
    expect(observedFallbackBytes[1]).toBeLessThanOrEqual(observedFallbackBytes[0]! * 1.1)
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

  it('extracts inline image metadata without serializing the image block as JSON', () => {
    const db = new Database(':memory:')
    const scalar = new Database(':memory:')
    try {
      migrateJournalDomainSchema(db)
      db.prepare(`INSERT INTO journal_chat_state(session_id,workspace_id,epoch,last_sequence,highest_fence)
        VALUES(?,?,?,?,1)`).run(TARGET.sessionId, 'workspace-perf', TARGET.epoch, 1)
      runJournalTransaction(db, () =>
        writeJournalDomainCurrentItem(db, TARGET, {
          item: {
            itemId: 'reply',
            revision: 1,
            sequence: 1,
            observedAt: 1,
            body: {
              kind: 'message',
              role: 'assistant',
              blocks: [
                {
                  type: 'image-ref',
                  url: `data:image/png;base64,${'A'.repeat(20 * ONE_MIB)}`,
                  alt: 'screenshot'
                },
                { type: 'text', text: 'Later prose preserved.' }
              ]
            }
          },
          hidden: false,
          ownerFence: 1
        })
      )
      let convertedBytes = 0
      const convert = scalar.prepare('SELECT json(?) AS value')
      db.function('count_block_json', (value) => {
        const json = convert.get(value)?.value
        if (typeof json !== 'string') {
          throw new Error('expected JSON text from block conversion')
        }
        convertedBytes += Buffer.byteLength(json)
        return json
      })
      const prepare = db.prepare.bind(db)
      vi.spyOn(db, 'prepare').mockImplementation((sql) =>
        prepare(sql.replaceAll('json(tree.value)', 'count_block_json(tree.value)'))
      )
      const result = readJournalDomainContinuation(db, TARGET, {
        kind: 'continuation-context',
        boundary: {
          beforeFence: 2,
          excludeSubmission: 'current',
          excludeStatus: true,
          maxReplyBytes: 128 * 1024
        }
      })
      expect(result).toMatchObject({
        context: {
          items: [
            {
              body: {
                blocks: [
                  { type: 'image-ref', alt: 'screenshot' },
                  { type: 'text', text: 'Later prose preserved.' }
                ]
              }
            }
          ]
        }
      })
      expect(convertedBytes).toBeGreaterThan(0)
      expect(convertedBytes).toBeLessThanOrEqual(160)
    } finally {
      vi.restoreAllMocks()
      scalar.close()
      db.close()
    }
  })
})
