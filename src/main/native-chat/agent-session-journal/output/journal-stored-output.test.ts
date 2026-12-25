import { createHash } from 'node:crypto'
import { zstdCompressSync, zstdDecompressSync } from 'node:zlib'
import { expect, it } from 'vitest'
import type { AgentJournalRenderItem } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import {
  hydrateJournalItemOutput,
  journalStoredTextJsonBytes,
  storeJournalItemOutput
} from './journal-stored-output'
import {
  decodeStoredOutputExcerpt,
  STORED_OUTPUT_EXCERPT_READ_BYTES
} from './journal-stored-output-excerpt'

// Escapes (control characters, quotes) restore at up to 6x their bytes; a lone surrogate must survive.
const OUTPUT = `${'line\u0001"\\\n'.repeat(3_000)}é\ud800 tail`

it('decodes a bounded JSON-string preview from the first block without splitting an emoji', () => {
  const prefix = 'escaped\u0000"\\'.padEnd(511, 'x')
  const variedText = createHash('shake256', { outputLength: 256 * 1024 })
    .update('preview')
    .digest('hex')
  const original = `${prefix}🟢${variedText}`
  const blob = Buffer.concat([Buffer.from([1]), zstdCompressSync(JSON.stringify(original))])
  expect(blob.length).toBeGreaterThan(STORED_OUTPUT_EXCERPT_READ_BYTES)
  expect(decodeStoredOutputExcerpt(blob.subarray(0, STORED_OUTPUT_EXCERPT_READ_BYTES))).toBe(
    `${prefix}\n…`
  )
  expect(decodeStoredOutputExcerpt(blob.subarray(0, 12))).toBeNull()
})

/** Matches v1.4.265's hydrateJournalItemOutput (ignores payload.head and extra marker fields). */
function hydrateV14265Shape<T extends AgentJournalRenderItem>(
  item: T,
  blob: Uint8Array | null | undefined
): T {
  const payload =
    item.body.kind === 'tool-call'
      ? item.body.output
      : item.body.kind === 'diff'
        ? item.body.patch
        : undefined
  const stored: unknown = payload && 'stored' in payload ? payload.stored : undefined
  if (
    !payload ||
    typeof stored !== 'object' ||
    stored === null ||
    !('truncated' in stored) ||
    typeof stored.truncated !== 'boolean'
  ) {
    return item
  }
  if (!blob || blob.length < 2 || blob[0] !== 1) {
    return item
  }
  const json = zstdDecompressSync(blob.subarray(1), {
    maxOutputLength: payload.byteLength * 6 + 64
  })
  const text: unknown = JSON.parse(json.toString('utf8'))
  if (
    typeof text !== 'string' ||
    (!stored.truncated && Buffer.byteLength(text, 'utf8') !== payload.byteLength)
  ) {
    return item
  }
  const restored = {
    head: text,
    byteLength: payload.byteLength,
    digest: payload.digest,
    truncated: stored.truncated
  }
  const body =
    item.body.kind === 'tool-call'
      ? { ...item.body, output: restored }
      : item.body.kind === 'diff'
        ? { ...item.body, patch: restored }
        : item.body
  return { ...item, body }
}

it('stores an empty inline preview, restores exact text, and records restored JSON length', () => {
  const item: AgentJournalRenderItem = {
    itemId: 'tool',
    revision: 1,
    sequence: 1,
    observedAt: 1,
    body: {
      kind: 'tool-call',
      name: 'shell',
      input: {},
      state: 'completed',
      output: {
        head: OUTPUT,
        byteLength: Buffer.byteLength(OUTPUT, 'utf8'),
        digest: 'digest',
        truncated: false
      }
    }
  }
  const stored = storeJournalItemOutput(item)!
  expect(stored.blob.length).toBeLessThan(OUTPUT.length / 10)
  expect(stored.item.body.kind === 'tool-call' && stored.item.body.output?.head).toBe('')
  expect(hydrateJournalItemOutput(stored.item, stored.blob)).toEqual(item)
  expect(hydrateV14265Shape(stored.item, stored.blob)).toEqual(item)
  expect(journalStoredTextJsonBytes(stored.item)).toBe(
    Buffer.byteLength(JSON.stringify(OUTPUT), 'utf8')
  )
})

it('compresses compressible outputs starting at 512 bytes and hydrates emojis identically on v1.4.265', () => {
  const medium = `${'a'.repeat(500)}🟢${'b'.repeat(200)}🟢${'c'.repeat(200)}`
  expect(medium.length).toBeLessThan(1_536)
  expect(Buffer.byteLength(medium, 'utf8')).toBeGreaterThanOrEqual(512)
  const item: AgentJournalRenderItem = {
    itemId: 'tool-medium',
    revision: 1,
    sequence: 1,
    observedAt: 1,
    body: {
      kind: 'tool-call',
      name: 'shell',
      input: {},
      state: 'completed',
      output: {
        head: medium,
        byteLength: Buffer.byteLength(medium, 'utf8'),
        digest: 'digest-medium',
        truncated: false
      }
    }
  }
  const stored = storeJournalItemOutput(item)!
  expect(stored).not.toBeNull()
  expect(stored.item.body.kind === 'tool-call' && stored.item.body.output?.head).toBe('')
  expect(hydrateJournalItemOutput(stored.item, stored.blob)).toEqual(item)
  expect(hydrateV14265Shape(stored.item, stored.blob)).toEqual(item)
})
