import { expect, it } from 'vitest'
import type { AgentJournalRenderItem } from '../../../shared/agent-session/journal/agent-session-journal-types'
import {
  hydrateJournalItemOutput,
  journalStoredTextJsonBytes,
  storeJournalItemOutput
} from './journal-stored-output'

// Escapes (control characters, quotes) restore at up to 6x their bytes; a lone surrogate must survive.
const OUTPUT = `${'line\u0001"\\\n'.repeat(3_000)}é\ud800 tail`

it('restores stored text exactly and sizes its restored JSON from the frame header', () => {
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
  expect(journalStoredTextJsonBytes(stored.item, stored.blob)).toBe(
    Buffer.byteLength(JSON.stringify(OUTPUT), 'utf8')
  )
})
