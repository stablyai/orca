import { expect, it } from 'vitest'
import { agentSessionFailureWords } from './agent-session-failure-words'
import { readHostFailureWords } from './agent-session-host-failure-words'

it('records an open conversation in the words older apps and saved chats know', () => {
  const words =
    'Another Codex window, terminal or chat has this conversation open. Close it there and try again.'
  const failure = { kind: 'conversationOpenElsewhere' } as const
  expect(agentSessionFailureWords(failure, { surface: 'row', agentName: 'Codex' }).text).toBe(words)
  expect(readHostFailureWords(words, failure, 'Codex')).toEqual({ surface: 'row' })
})
