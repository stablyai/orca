import { expect, it } from 'vitest'
import { unaskedOwnerPostIds } from './BotGroupUnaskedLine'

it('names only an owner post that stored no turn and no remote ask', () => {
  expect([
    ...unaskedOwnerPostIds([
      { id: 'plain', author: { kind: 'owner' }, turns: [] },
      { id: 'turn', author: { kind: 'owner' }, turns: [{}] },
      { id: 'remote', author: { kind: 'owner' }, turns: [], remoteAsks: [{}] },
      { id: 'bot', author: { kind: 'bot' }, turns: [] }
    ])
  ]).toEqual(['plain'])
})
