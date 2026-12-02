// PR #54026 — Bounded continuation-context hydration contract: exporting a chat with N (256) or
// 10N (2,560) compressed 1 MiB stored tool outputs must not inflate full blobs or serialize full
// items, and legacy markers without jsonBytes must stop decompression at the inline bound.
import type * as Zlib from 'node:zlib'
import { afterEach, describe, expect, it, vi } from 'vitest'
import Database from '../../sqlite/sync-database'
import type { AgentJournalRenderItem } from '../../../shared/agent-session/journal/agent-session-journal-types'
import { runJournalTransaction } from './database/journal-database'
import { migrateJournalDomainSchema } from './journal-domain-schema'
import { readJournalDomainContinuation } from './journal-sql-continuation-context'
import { settleJournalLazyOutputs, storeJournalItemOutput } from './journal-stored-output'
import { journalSqlReads } from './journal-sql-reads'
import { readJournalSqlPoint } from './journal-sql-point-read'
import { buildStructuredAgentSessionProviderHandoffText } from '../agent-session-wire/operations/structured-agent-session-provider-handoff'
import { readReplacementCatchUp } from '../agent-session-wire/structured-agent-session-replacement-catch-up'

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
      metrics.compressedBytes += args[0].byteLength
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
const ONE_MIB_OUTPUT =
  `${'START-MARKER '.repeat(40)}${'tool output payload line\n'.repeat(42_000)}${' END-MARKER'.repeat(40)}`.slice(
    0,
    ONE_MIB
  )
const EXPECTED_EXCERPT = ''

function seedCompressedOutputs(
  count: number,
  options: {
    output?: string
    legacyTruncatedWithoutJsonBytes?: boolean
    inputText?: string
    includeDiff?: boolean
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
  const diff = options.includeDiff
    ? storeJournalItemOutput({
        ...template,
        body: {
          kind: 'diff',
          path: 'file.ts',
          patch: {
            head: ONE_MIB_OUTPUT.replaceAll('START-MARKER', 'PATCH-MARKER'),
            byteLength: ONE_MIB,
            digest: 'sha256:diff',
            truncated: false
          }
        }
      })
    : null
  if (options.includeDiff && !diff) {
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
      const patch = i === count - 1 ? diff : null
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

  it('only decodes one block per selected excerpt at N and 10N for both send paths', async () => {
    for (const count of [32, 320]) {
      const db = seedCompressedOutputs(count, { includeDiff: true })
      try {
        const reads = journalSqlReads(
          { point: async (request) => readJournalSqlPoint(db, request) },
          TARGET.sessionId
        )
        const journal = { reads, stateDirectory: '' }
        for (const send of [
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
        ]) {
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
})
