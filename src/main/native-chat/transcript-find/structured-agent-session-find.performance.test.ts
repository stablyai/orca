import { afterEach, expect, it } from 'vitest'
import {
  JOURNAL_FIND_ROWS_PAGE,
  type JournalFindRow,
  type JournalSqlFindReads
} from '../agent-session-journal/find/journal-find-reads'
import { findInStructuredAgentSession } from './structured-agent-session-find'
import { findJournal } from './structured-agent-session-find.test-fixture'

// PR #54126 guards against duplicate header reads and text parsing during whole-chat Find.
let journal: ReturnType<typeof findJournal> | undefined
afterEach(() => {
  journal?.db.close()
  journal = undefined
})

it('reads and parses each settled message once while Find stays open', async () => {
  const current = (journal = findJournal())
  for (let sequence = 1; sequence <= 1100; sequence++) {
    current.say(sequence, sequence % 2 ? 'user' : 'assistant', `message ${sequence} needle`)
  }
  current.say(1101, 'assistant', 'streaming needle', 'running')
  const find = (query: string) => findInStructuredAgentSession(current.reads, 'perf', { query })

  const [first, concurrent] = await Promise.all([find('needle'), find('message 1')])
  expect(first.totalMatches).toBe(1100)
  expect(concurrent.totalMatches).toBe(212)
  expect(current.textReads).toHaveLength(1100)
  expect(current.headerPages()).toBe(2)
  expect((await find('message 1')).totalMatches).toBe(212)
  expect((await find('needle')).totalMatches).toBe(1100)
  expect(current.headerPages()).toBe(2)
  expect(current.textReads).toHaveLength(1100)

  current.say(1102, 'user', 'settled needle')
  expect((await find('needle')).totalMatches).toBe(1101)
  expect(current.headerPages()).toBe(4)
  expect(current.textReads.slice(1100)).toEqual(['m1102'])
})

it('reads only the new settled row on a repeated query in a 100k-row chat', async () => {
  const rows: JournalFindRow[] = Array.from({ length: 100_000 }, (_, i) => ({
    itemId: `m${i + 1}`,
    sequence: i + 1,
    sequenceIndex: 0,
    ordinal: 0,
    revision: 1
  }))
  const textReads: string[] = []
  const reads: JournalSqlFindReads = {
    findRows: async (after) => {
      const revision = { epoch: 'e1', sequence: rows.length }
      if (after === undefined) {
        return { kind: 'find-rows', revision, rows: [], done: true }
      }
      const start = after ? after.sequence : 0
      const page = rows.slice(start, start + JOURNAL_FIND_ROWS_PAGE)
      return {
        kind: 'find-rows',
        revision,
        rows: page,
        done: start + page.length >= rows.length
      }
    },
    findTexts: async (itemIds) => {
      textReads.push(...itemIds)
      return {
        kind: 'find-texts',
        epoch: 'e1',
        consumed: itemIds.length,
        texts: itemIds.map((itemId) =>
          itemId === 'oversized'
            ? { itemId, revision: 1, count: null }
            : { itemId, revision: 1, text }
        )
      }
    }
  }
  const text = `needle ${'x'.repeat(1000)}`
  const find = (query: string, range?: { from: number; to: number }) =>
    findInStructuredAgentSession(reads, 'perf-100k', { query, range })

  expect((await find('needle')).totalMatches).toBe(100_000)
  expect(textReads).toHaveLength(100_000)

  textReads.length = 0
  rows.push({ itemId: 'm100001', sequence: 100_001, sequenceIndex: 0, ordinal: 0, revision: 1 })
  expect((await find('needle')).totalMatches).toBe(100_001)
  expect(textReads).toEqual(['m100001'])

  textReads.length = 0
  rows.push({ itemId: 'oversized', sequence: 100_002, sequenceIndex: 0, ordinal: 0, revision: 1 })
  await expect(find('needle')).rejects.toThrow('Could not search the entire chat history')
  expect(textReads).toEqual(['oversized'])

  textReads.length = 0
  await expect(find('needle', { from: 100_000, to: 100_001 })).rejects.toThrow(
    'Could not search the entire chat history'
  )
  expect(textReads).toHaveLength(0)

  rows.push({ itemId: 'm100003', sequence: 100_003, sequenceIndex: 0, ordinal: 0, revision: 1 })
  await expect(find('needle')).rejects.toThrow('Could not search the entire chat history')
  expect(textReads).toEqual(['m100003'])
})

// The real Markdown parse of a 9 MiB message can exceed the default timeout on a shared runner.
it('reuses a large row projection across concurrent and consecutive queries after canceling', async () => {
  const current = (journal = findJournal())
  current.say(1, 'assistant', `${'x'.repeat(9 * 2 ** 20)} needle other`)
  const controller = new AbortController()
  const readTexts = current.reads.findTexts
  current.reads.findTexts = async (...args) => {
    const page = await readTexts(...args)
    setImmediate(() => controller.abort(new Error('Find closed')))
    return page
  }
  const find = (query: string, signal?: AbortSignal) =>
    findInStructuredAgentSession(current.reads, 'large-projection', { query }, signal)

  const [canceled, concurrent] = await Promise.allSettled([
    find('absent', controller.signal),
    find('needle')
  ])
  expect(canceled).toMatchObject({ status: 'rejected', reason: new Error('Find closed') })
  expect(concurrent).toMatchObject({ status: 'fulfilled', value: { totalMatches: 1 } })
  expect((await find('other')).totalMatches).toBe(1)
  expect(current.textReads).toEqual(['m1'])
  expect(current.countReads).toEqual([])
}, 30_000)
