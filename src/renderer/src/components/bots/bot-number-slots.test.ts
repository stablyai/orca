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
  assignBotSlot(local, 0)
  assignBotSlot(remote, 1)
  chatSlots(local, ['a', 'b'])
  chatSlots(remote, ['b', 'a'])
  assignBotSlot(local, 6)
  expect(readBotSlots()).toEqual([
    null,
    botRefKey(remote),
    null,
    null,
    null,
    null,
    botRefKey(local)
  ])
  assignBotSlot(remote, 6)
  expect(readBotSlots().filter(Boolean)).toEqual([botRefKey(remote)])
  expect(chatSlots(local, ['b', 'a'])[0]).toBe('a')
  expect(chatSlots(remote, ['a', 'b'])[0]).toBe('b')
  assignBotSlot(remote, null)
  expect(readBotSlots().some(Boolean)).toBe(false)
})
