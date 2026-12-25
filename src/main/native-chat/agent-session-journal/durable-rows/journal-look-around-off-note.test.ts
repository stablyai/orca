import { describe, expect, it } from 'vitest'
import type { AgentJournalItemBody } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import {
  lookAroundOffNoteBody,
  lookAroundOffNoteOf,
  tidyUpOffNoteBody,
  tidyUpOffNoteOf
} from '../../../../shared/bots/look-around/bot-look-around-off-note'
import { botFailure } from '../../../../shared/bots/bot-failure-copy'
import { botRunFailure } from '../../../bots/bot-run-failure-code'
import { storedItemBody } from './journal-storage-schema'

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

  it('keeps the Tidy-up turned-off code and its last error through storage', () => {
    const error = "The last tidy-up didn't finish."
    const note = { botId: 'bot-1', count: 10, error, failure: botRunFailure(error) }
    expect(note.failure).toEqual(botFailure('tidyUpUnfinished'))
    const read = stored(tidyUpOffNoteBody(note))
    expect(read).toEqual({
      kind: 'status',
      text: "Tidy-up turned off: the last 10 tidy-ups failed. The last tidy-up didn't finish.",
      presentation: 'look-around-off',
      tidyUpOff: note
    })
    expect(tidyUpOffNoteOf(read)).toEqual(note)
    expect(lookAroundOffNoteOf(read)).toBeNull()
  })
})
