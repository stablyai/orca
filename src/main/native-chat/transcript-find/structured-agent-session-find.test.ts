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

// This exercises real SQLite writes and Markdown projection across 69 MiB on shared runners.
it('finds old matches past 64 MiB of prose with the reader reply limit enforced', async () => {
  journal = findJournal()
  journal.say(1, 'user', 'old needle and old needle')
  journal.say(2, 'assistant', `${'x'.repeat(33 * 2 ** 20)} large needle`)
  const text = `recent needle ${'x'.repeat(2 ** 20)}`
  for (let sequence = 3; sequence < 38; sequence++) {
    journal.say(sequence, 'user', text)
  }
  journal.say(38, 'user', `newest ${'x'.repeat(2 ** 20)}`)
  const find = (input: Parameters<typeof findInStructuredAgentSession>[2]) =>
    findInStructuredAgentSession(journal.reads, 'over-reader-cap', input)
  expect(await find({ query: 'needle', anchor: 38, firstOnly: true })).toMatchObject({
    match: { itemId: 'm1', occurrence: 0 }
  })
  const [full, otherQuery] = await Promise.all([
    find({ query: 'needle', index: 1, range: { from: 36, to: 38 } }),
    find({ query: 'xyz' })
  ])
  expect(full).toMatchObject({
    complete: true,
    totalMatches: 38,
    before: 36,
    match: { itemId: 'm1', occurrence: 1, index: 1 }
  })
  expect(otherQuery).toMatchObject({ complete: true, totalMatches: 0 })
  expect(journal.countReads).toEqual(['m2', 'm2'])
}, 120_000)

it('counts equivalent quote and sigma forms across journal rows', async () => {
  journal = findJournal()
  journal.say(1, 'user', '“ΟΣ” and it’s')
  journal.say(2, 'assistant', `"οσ" and it's`)
  const find = (query: string, foldSearchVariants?: true) =>
    findInStructuredAgentSession(journal.reads, 'unicode', { query, foldSearchVariants })
  expect((await find('"ος"', true)).totalMatches).toBe(2)
  expect((await find('“οσ”', true)).totalMatches).toBe(2)
  expect((await find("it's", true)).totalMatches).toBe(2)
  expect((await find('it’s', true)).totalMatches).toBe(2)
  // An older client highlights without these folds, so its counts must not use them.
  expect((await find("it's")).totalMatches).toBe(1)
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

it('separates cached mail text and match counts by JSON visibility', async () => {
  journal = findJournal()
  journal.seedItem({
    itemId: 'mail',
    revision: 1,
    sequence: 1,
    observedAt: 1,
    turnScope: { kind: 'thread' },
    body: {
      kind: 'message',
      role: 'user',
      blocks: [{ type: 'text', text: 'Subject Body {"taskId":1}' }],
      from: {
        kind: 'agent',
        senders: [],
        orchestration: {
          message: 'mail-notice',
          mailbox: 'term_reader',
          dispatchId: null,
          messages: [
            {
              messageId: 'm1',
              runId: 'r1',
              from: 'term_worker',
              content: { subject: [0, 7], body: [8, 12], payload: [13, 25] }
            }
          ]
        }
      }
    }
  })
  journal.say(2, 'user', 'Another row')
  const search = async (showMailJson?: true, query = 'taskId') =>
    (
      await findInStructuredAgentSession(journal.reads, 'mail-chat', {
        query,
        showMailJson,
        range: { from: 2, to: 2 }
      })
    ).totalMatches
  expect(await search()).toBe(0)
  expect(await search(true)).toBe(1)
  expect(await search()).toBe(0)
  expect(await search(undefined, 'Body')).toBe(1)
})
