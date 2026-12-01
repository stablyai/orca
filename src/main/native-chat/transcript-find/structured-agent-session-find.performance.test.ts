import { afterEach, expect, it } from 'vitest'
import { findInStructuredAgentSession } from './structured-agent-session-find'
import { findJournal } from './structured-agent-session-find.test-fixture'

// Guards the re-parse found in #54008's review: Find parses each settled message once per Find
// session, so a new query or a refresh reads only messages that settled since.
let journal: ReturnType<typeof findJournal>
afterEach(() => journal.db.close())

it('reads and parses each settled message once while Find stays open', async () => {
  journal = findJournal()
  for (let sequence = 1; sequence <= 300; sequence++) {
    journal.say(sequence, sequence % 2 ? 'user' : 'assistant', `message ${sequence} needle`)
  }
  journal.say(301, 'assistant', 'streaming needle', 'running')
  const find = (query: string) => findInStructuredAgentSession(journal.reads, 'perf', { query })

  expect((await find('needle')).totalMatches).toBe(300)
  expect(journal.textReads).toHaveLength(300)
  expect((await find('message 1')).totalMatches).toBe(111)
  expect((await find('needle')).totalMatches).toBe(300)
  expect(journal.textReads).toHaveLength(300)

  journal.say(302, 'user', 'settled needle')
  expect((await find('needle')).totalMatches).toBe(301)
  expect(journal.textReads.slice(300)).toEqual(['m302'])
})
