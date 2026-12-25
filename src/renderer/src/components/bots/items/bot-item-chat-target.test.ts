import { expect, it } from 'vitest'
import { makeTestBotItem } from '../../../../../shared/bots/items/bot-item.test-fixture'
import { botItemChatTarget } from './bot-item-chat-target'

it('routes a deleted original chat to Home Chat while preserving live and closed chat targets', () => {
  const live = makeTestBotItem(1, {
    chat: { id: 'side-1', kind: 'chat', title: 'Side chat' }
  })
  expect(botItemChatTarget({ chatSessionId: 'home-1' }, live)).toEqual({
    sessionId: 'side-1',
    isHome: false,
    gone: false
  })

  const deleted = makeTestBotItem(2, {
    chat: { id: 'side-deleted', kind: 'chat', title: 'Old chat', gone: true }
  })
  expect(botItemChatTarget({ chatSessionId: 'home-1' }, deleted)).toEqual({
    sessionId: 'home-1',
    isHome: true,
    gone: true
  })

  expect(botItemChatTarget({ chatSessionId: null }, deleted)).toEqual({
    sessionId: null,
    isHome: false,
    gone: true
  })
})
