import { expect, it } from 'vitest'
import { createJournalReducerState } from '../projection/journal-reducer'
import legacy from './__fixtures__/journal-outcome-format-1.json'
import { encodeJournalOutcomes, journalOutcomeScalars } from './journal-outcome-codec'
import { outcomeFormat1Stored } from './journal-outcome-format-1'
import { admitOutcomeFormat3 } from './journal-outcome-format-3'

it('keeps the domain enqueue time out of frozen queue card records', () => {
  const prior = legacy.outcomes.find((row) => row[1] === 'queue.cards')!
  const [key, card] = outcomeFormat1Stored['queue.cards'].parse(JSON.parse(String(prior[5])))
  const value = { ...card, enqueuedAt: 1_800_000_000_000 }
  const state = createJournalReducerState(legacy.sessionId, legacy.epoch)
  const encoded = encodeJournalOutcomes(
    state,
    [{ path: 'queue.cards', key, value, deleted: false, reinsert: false }],
    journalOutcomeScalars(state),
    (_, original) => original,
    3
  )
  const record = encoded.values.find((row) => row.field === 'queue.cards')!
  expect(admitOutcomeFormat3(record)).toEqual({ entryKey: key, kept: [key, card] })
  // A legacy reader must still reject keys it never declared.
  expect(admitOutcomeFormat3({ ...record, json: JSON.stringify([key, value]) })).toBe('unknown')
})
