import { afterEach, expect, it } from 'vitest'
import { findTextMatchRanges } from '../../../shared/text-search/text-match-ranges'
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

it('finds old matches past 64 MiB of prose with the reader reply limit enforced', async () => {
  journal = findJournal()
  journal.say(1, 'user', 'old needle and old needle')
  journal.say(2, 'assistant', `${'x'.repeat(9 * 2 ** 20)} large needle`)
  const text = `recent needle ${'x'.repeat(2 ** 20)}`
  for (let sequence = 3; sequence <= 62; sequence++) {
    journal.say(sequence, 'user', text)
  }
  const find = (input: Parameters<typeof findInStructuredAgentSession>[2]) =>
    findInStructuredAgentSession(journal.reads, 'over-reader-cap', input)
  expect(await find({ query: 'old needle', anchor: 3, firstOnly: true })).toMatchObject({
    match: { itemId: 'm1', occurrence: 0 }
  })
  expect(await find({ query: 'needle', index: 1, range: { from: 60, to: 62 } })).toMatchObject({
    complete: true,
    totalMatches: 63,
    before: 60,
    match: { itemId: 'm1', occurrence: 1, index: 1 }
  })
}, 60_000)

it('uses the same per-character sigma folding as DOM Find', async () => {
  journal = findJournal()
  journal.say(1, 'user', 'ΟΣ')
  const find = (query: string) => findInStructuredAgentSession(journal.reads, 'sigma', { query })
  expect((await find('Σ')).totalMatches).toBe(1)
  expect((await find('ς')).totalMatches).toBe(0)
  expect(findTextMatchRanges('ΟΣ', 'Σ')).toEqual([{ start: 1, end: 2 }])
  expect(findTextMatchRanges('ΟΣ', 'ς')).toEqual([])
})

it('cancels a first-hit scan during a single oversized row', async () => {
  journal = findJournal()
  journal.say(1, 'user', 'a'.repeat(3 * 2 ** 20 - 1))
  const controller = new AbortController()
  const findTexts = journal.reads.findTexts
  journal.reads.findTexts = async (...args) => {
    const result = await findTexts(...args)
    setImmediate(() => controller.abort(new Error('Find closed')))
    return result
  }
  await expect(
    findInStructuredAgentSession(
      journal.reads,
      'cancel-during-row',
      { query: 'a', firstOnly: true },
      controller.signal
    )
  ).rejects.toThrow('Find closed')
  journal.reads.findTexts = findTexts
  const result = await findInStructuredAgentSession(journal.reads, 'cancel-during-row', {
    query: 'aaa'
  })
  expect(result.totalMatches).toBe(1_048_575)
})
