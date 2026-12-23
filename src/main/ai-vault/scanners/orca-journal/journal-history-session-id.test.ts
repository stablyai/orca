import { expect, it } from 'vitest'
import { journalHistorySessionId } from './journal-history-session-id'

it('uses the Pi transcript id without disclosing the journal handle path on either platform', () => {
  const id = '13c22c11-79da-483b-b2ab-bf1c4a2af503'
  expect(journalHistorySessionId('pi', `/private/project/2026-03-11_${id}.jsonl`)).toBe(id)
  expect(journalHistorySessionId('pi', 'C:\\Users\\example\\sessions\\legacy.jsonl')).toBe('legacy')
})
