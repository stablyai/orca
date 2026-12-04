import { describe, expect, it } from 'vitest'
import type { AgentJournalItemBody } from '../../../shared/agent-session/journal/agent-session-journal-types'
import {
  lookAroundOffNoteBody,
  lookAroundOffNoteOf
} from '../../../shared/bots/bot-look-around-off-note'
import { storedItemBody } from './durable-rows/journal-storage-schema'

// The body as it comes back from the journal's storage, which keeps only the keys it declares.
const stored = (body: AgentJournalItemBody): AgentJournalItemBody =>
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the storage schema parses exactly the journal body shape.
  storedItemBody.parse(JSON.parse(JSON.stringify(body))) as AgentJournalItemBody

describe('the Look around turned-off note', () => {
  it('keeps its code and its English text through storage', () => {
    const read = stored(lookAroundOffNoteBody({ botId: 'bot-1', count: 10 }))
    expect(read).toEqual({
      kind: 'status',
      text: 'Look around turned off: the last 10 looks failed. Turn it back on in Settings.',
      presentation: 'look-around-off',
      lookAroundOff: { botId: 'bot-1', count: 10 }
    })
    expect(lookAroundOffNoteOf(read)).toEqual({ botId: 'bot-1', count: 10 })
  })
})
