import { expect, it } from 'vitest'
import { knowledgeAudienceOf, knowledgeConversationId } from './knowledge-session-audience'

it('never promotes unknown, mixed, paired or unstamped worker authority into the private partition', () => {
  const facts = {
    botId: 'garden-bot',
    sessionId: 'session_12345678',
    rootSessionId: 'root_session_12345678',
    conversationAskers: [{ kind: 'owner' as const }],
    turnAskers: [{ kind: 'owner' as const }],
    turnKey: 'host-turn-1',
    pairedTypist: false,
    readOnly: false
  }
  expect(knowledgeAudienceOf(facts)).toEqual({
    kind: 'owner-private',
    botId: 'garden-bot',
    sessionId: 'session_12345678'
  })
  for (const restricted of [
    { ...facts, turnAskers: [{ kind: 'unknown' as const }] },
    { ...facts, conversationAskers: [] },
    { ...facts, turnKey: null },
    { ...facts, pairedTypist: true },
    { ...facts, readOnly: true },
    { ...facts, workerStamp: null },
    { ...facts, workerStamp: '[{"kind":"owner"}]' }
  ]) {
    expect(knowledgeAudienceOf(restricted)).toEqual({
      kind: 'conversation',
      botId: 'garden-bot',
      sessionId: 'f36fc59f-de89-59d8-af36-88eb326ab2b3',
      sessionKey: 'root_session_12345678'
    })
  }
  expect(knowledgeConversationId('another_session_12345678')).not.toBe(
    knowledgeConversationId(facts.rootSessionId)
  )
})
