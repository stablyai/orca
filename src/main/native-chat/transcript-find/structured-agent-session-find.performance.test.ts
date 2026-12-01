import { afterEach, expect, it } from 'vitest'
import { findInStructuredAgentSession } from './structured-agent-session-find'
import { findJournal } from './structured-agent-session-find.test-fixture'

// PR #54126 guards against duplicate header reads and text parsing during whole-chat Find.
let journal: ReturnType<typeof findJournal>
afterEach(() => journal.db.close())

it('reads and parses each settled message once while Find stays open', async () => {
  journal = findJournal()
  for (let sequence = 1; sequence <= 1100; sequence++) {
    journal.say(sequence, sequence % 2 ? 'user' : 'assistant', `message ${sequence} needle`)
  }
  journal.say(1101, 'assistant', 'streaming needle', 'running')
  const find = (query: string) => findInStructuredAgentSession(journal.reads, 'perf', { query })

  const [first, concurrent] = await Promise.all([find('needle'), find('message 1')])
  expect(first.totalMatches).toBe(1100)
  expect(concurrent.totalMatches).toBe(212)
  expect(journal.textReads).toHaveLength(1100)
  expect(journal.headerPages()).toBe(2)
  expect((await find('message 1')).totalMatches).toBe(212)
  expect((await find('needle')).totalMatches).toBe(1100)
  expect(journal.headerPages()).toBe(2)
  expect(journal.textReads).toHaveLength(1100)

  journal.say(1102, 'user', 'settled needle')
  expect((await find('needle')).totalMatches).toBe(1101)
  expect(journal.headerPages()).toBe(4)
  expect(journal.textReads.slice(1100)).toEqual(['m1102'])
})
