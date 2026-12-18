// @vitest-environment happy-dom
import { botRefKey } from '@/lib/bot-hosts'
import { expect, it } from 'vitest'
import { assignBotSlot, readBotSlots, chatSlots, reconcileChatSlots } from './bot-number-slots'

it('keeps side chat numbers across reorder, closure, overflow and a new chat', () => {
  const initial = reconcileChatSlots([], ['a', 'b', 'c', 'd', 'e', 'f'])
  const closed = reconcileChatSlots(initial, ['f', 'e', 'd', 'c', 'a'])
  expect(closed).toEqual(['a', null, 'c', 'd', 'e', 'f'])
  const reopened = reconcileChatSlots(closed, ['f', 'g', 'a', 'c', 'd', 'e'])
  expect(reopened).toEqual(['a', 'g', 'c', 'd', 'e', 'f'])
})

it('keeps chats with their host and bot when a number moves or changes owners', () => {
  const local = { hostId: 'local', id: 'shared-id' } as const
  const remote = { hostId: 'runtime:other', id: 'shared-id' } as const
  assignBotSlot('first', local, 0)
  assignBotSlot('first', remote, 1)
  chatSlots('first', local, ['a', 'b'])
  chatSlots('first', remote, ['b', 'a'])
  assignBotSlot('first', local, 6)
  expect(readBotSlots('first')).toEqual([
    null,
    botRefKey(remote),
    null,
    null,
    null,
    null,
    botRefKey(local)
  ])
  assignBotSlot('first', remote, 6)
  expect(readBotSlots('first').filter(Boolean)).toEqual([botRefKey(remote)])
  expect(chatSlots('first', local, ['b', 'a'])[0]).toBe('a')
  expect(chatSlots('first', remote, ['a', 'b'])[0]).toBe('b')
  assignBotSlot('first', remote, null)
  expect(readBotSlots('first').some(Boolean)).toBe(false)
})

it('isolates the same digit and same hosted bot across profiles without adopting unowned v1 data', () => {
  const bot = { hostId: 'local', id: 'one' } as const
  const other = { hostId: 'local', id: 'two' } as const
  localStorage.setItem('orca:bot-number-slots:v1', JSON.stringify([botRefKey(other)]))
  localStorage.setItem(`orca:bot-chat-slots:v1:${botRefKey(bot)}`, JSON.stringify(['b', 'a']))
  expect(readBotSlots('A').some(Boolean)).toBe(false)
  assignBotSlot('A', bot, 0)
  expect(readBotSlots('B').some(Boolean)).toBe(false)
  assignBotSlot('B', other, 0)
  expect(readBotSlots('A')[0]).toBe(botRefKey(bot))
  expect(readBotSlots('B')[0]).toBe(botRefKey(other))
  expect(chatSlots('A', bot, ['a', 'b'])[0]).toBe('a')
  expect(chatSlots('B', bot, ['b', 'a'])[0]).toBe('b')
  expect(chatSlots('A', bot, ['b', 'a'])[0]).toBe('a')
  assignBotSlot('B', other, null)
  expect(readBotSlots('B').some(Boolean)).toBe(false)
  expect(readBotSlots('A')[0]).toBe(botRefKey(bot))
})
