import { afterEach, expect, it } from 'vitest'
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
