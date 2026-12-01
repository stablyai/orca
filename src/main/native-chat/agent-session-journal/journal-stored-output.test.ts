import { expect, it } from 'vitest'
import type { AgentJournalRenderItem } from '../../../shared/agent-session/journal/agent-session-journal-types'
import {
  hydrateJournalItemOutput,
  journalStoredTextJsonBytes,
  storeJournalItemOutput
} from './journal-stored-output'

// Escapes (control characters, quotes) restore at up to 6x their bytes; a lone surrogate must survive.
const OUTPUT = `${'line\u0001"\\\n'.repeat(3_000)}é\ud800 tail`

it('restores stored text exactly and records its restored JSON length in the row', () => {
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
  expect(hydrateJournalItemOutput(stored.item, stored.blob)).toEqual(item)
  expect(journalStoredTextJsonBytes(stored.item)).toBe(
    Buffer.byteLength(JSON.stringify(OUTPUT), 'utf8')
  )
})

it('keeps the inline preview surrogate-safe when emojis straddle both head and tail cuts', () => {
  // 511 + high surrogate at index 511 (head cut = 512), and low surrogate at -512 (tail cut = 512).
  const headText = `${'a'.repeat(511)}🟢${'b'.repeat(2_000)}🟢${'c'.repeat(511)}`
  const item: AgentJournalRenderItem = {
    itemId: 'tool-emoji',
    revision: 1,
    sequence: 1,
    observedAt: 1,
    body: {
      kind: 'tool-call',
      name: 'shell',
      input: {},
      state: 'completed',
      output: {
        head: headText,
        byteLength: Buffer.byteLength(headText, 'utf8'),
        digest: 'digest-emoji',
        truncated: false
      }
    }
  }
  const stored = storeJournalItemOutput(item)!
  expect(stored.item.body.kind).toBe('tool-call')
  if (stored.item.body.kind === 'tool-call') {
    expect(/[\uD800-\uDFFF]/u.test(stored.item.body.output?.head ?? '')).toBe(false)
    expect(stored.item.body.output?.head).toBe(`${'a'.repeat(511)}\n…\n${'c'.repeat(511)}`)
  }
})
