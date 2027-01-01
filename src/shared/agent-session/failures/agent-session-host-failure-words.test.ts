import { expect, it } from 'vitest'
import { readHostFailureWords } from './agent-session-host-failure-words'

it.each([
  'Another Codex window, terminal or chat has this conversation open. Close it there and try again.',
  'This chat is open in another app, terminal or chat. Close it there and try again.'
])('recognises what an older or a current host saved, so clients translate it: %s', (text) => {
  expect(readHostFailureWords(text, { kind: 'conversationOpenElsewhere' }, 'Codex')).toEqual({
    surface: 'row'
  })
})
