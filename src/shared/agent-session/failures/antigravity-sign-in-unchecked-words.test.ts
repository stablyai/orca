import { expect, it } from 'vitest'
import { agentSessionFailureFact, type AgentSessionFailureFact } from './agent-session-failure'
import { agentSessionFailureSentence } from './agent-session-failure-words'

// Desktop rows, phone rows, rows already in a journal and an older host's failures all carry the
// same notSignedIn fact; the words are picked when the row is read. agy answers "Authentication
// required" while its keyring stalls, so for Antigravity none of them may say it isn't signed in.
const facts: [string, AgentSessionFailureFact][] = [
  ['agy’s own login', agentSessionFailureFact('notSignedIn', { account: 'system' })],
  ['a Settings method', agentSessionFailureFact('notSignedIn')],
  // A journal row written before this build: the bare stored shape.
  ['a stored row', { kind: 'notSignedIn' } as AgentSessionFailureFact]
]

it.each(facts)('words an Antigravity sign-in failure on %s as can’t check', (_label, fact) => {
  for (const surface of ['row', 'rejection'] as const) {
    const sentence = agentSessionFailureSentence(fact, surface, { agentName: 'Antigravity' })
    expect(sentence).not.toMatch(/isn['’]t signed in/i)
    expect(sentence).toMatch(/can['’]t check Antigravity sign-in/i)
  }
})

it('keeps the stored fact kind, so older clients still read the row', () => {
  expect(agentSessionFailureFact('notSignedIn', { account: 'system' }).kind).toBe('notSignedIn')
})

it('keeps other agents’ sign-in wording', () => {
  expect(
    agentSessionFailureSentence(agentSessionFailureFact('notSignedIn'), 'row', {
      agentName: 'Codex'
    })
  ).toMatch(/isn['’]t signed in/i)
})
