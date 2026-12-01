import { afterEach, expect, it } from 'vitest'
import { findInStructuredAgentSession } from './structured-agent-session-find'
import { findJournal } from './structured-agent-session-find.test-fixture'

let journal: ReturnType<typeof findJournal>
afterEach(() => journal.db.close())

it('finds drawn text in settled prose only, in transcript order, by occurrence', async () => {
  journal = findJournal()
  journal.say(1, 'user', 'Where is the **needle**?')
  journal.say(2, 'assistant', 'still writing needle', 'running')
  journal.say(3, 'reasoning', 'thinking about the needle')
  journal.say(4, 'assistant', 'A needle, then a NEEDLE.\n\n```\nneedle()\n```', 'completed')
  // Drawn as math, and split across two drawn runs: neither shows the word.
  journal.say(5, 'assistant', '$needle$ and `nee`dle')
  journal.say(6, 'user', 'one more <!-- needle')
  journal.say(7, 'user', 'last needle')
  const find = (input: Parameters<typeof findInStructuredAgentSession>[2]) =>
    findInStructuredAgentSession(journal.reads, 'chat', input)

  const full = await find({ query: 'needle', range: { from: 2, to: 5 } })
  expect(full).toEqual({
    totalMatches: 6,
    complete: true,
    match: { itemId: 'm1', sequence: 1, occurrence: 0, index: 0 },
    before: 1,
    covered: [
      { itemId: 'm4', sequence: 4, count: 3, startIndex: 1 },
      { itemId: 'm5', sequence: 5, count: 0, startIndex: 4 }
    ]
  })
  expect((await find({ query: 'needle', index: 2 })).match).toEqual({
    itemId: 'm4',
    sequence: 4,
    occurrence: 1,
    index: 2
  })
  expect((await find({ query: 'needle', anchor: 5 })).match?.itemId).toBe('m6')
  expect((await find({ query: 'needle', anchor: 8 })).match?.itemId).toBe('m1')
  expect(await find({ query: 'needle', anchor: 5, firstOnly: true })).toMatchObject({
    complete: false,
    match: { itemId: 'm6', occurrence: 0, index: -1 }
  })
})
