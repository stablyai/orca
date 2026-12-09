import { expect, it } from 'vitest'
import { prepareVibeRewind, resolveVibeTurnIndex } from './vibe-native-checkpoints'

it('resolves Orca turn identities and rewinds before the original input after steering', async () => {
  const turns = [
    { id: 'native1', inputEntryId: 'steering-message', status: 'completed' },
    { id: 'native2', inputEntryId: 'prompt:second', status: 'completed' }
  ]
  const history = [
    { id: 'prompt:first', turnId: 'native1', type: 'message', role: 'user' },
    { id: 'steering-message', turnId: 'native1', type: 'message', role: 'user' }
  ]
  const request = async (method: string) => ({
    items: method === 'session/turns/list' ? turns : history
  })
  expect(await resolveVibeTurnIndex(request, 'session', turns, 'p:session:prompt%3Afirst')).toBe(0)
  expect(await prepareVibeRewind(request, 'session', 'p:session:prompt%3Afirst')).toEqual({
    ok: true,
    entryId: 'prompt:first',
    revert: { threadId: 'session', beforeTurnId: 'p:session:prompt%3Afirst', keptTurnId: null }
  })
  expect(await resolveVibeTurnIndex(request, 'another', turns, 'p:session:prompt%3Afirst')).toBe(-1)
  turns[1].status = 'in_progress'
  expect(await prepareVibeRewind(request, 'session', 'p:session:prompt%3Afirst')).toEqual({
    ok: false,
    reason: 'busy'
  })
})
