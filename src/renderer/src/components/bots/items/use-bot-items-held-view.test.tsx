// @vitest-environment happy-dom
// Picking another person never empties the list between the two: it changes once, or says the read failed.
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import type { Bot } from '../../../../../shared/bot-types'
import type { BotItemsWhose } from '../../../../../shared/bots/chats/bot-chat-people'
import { BOT_ITEM_NO_FILTER } from '../../../../../shared/bots/bot-item-groups'
import { makeTestBotItem } from '../../../../../shared/bots/items/bot-item.test-fixture'
import { useBotItemsHeldView } from './use-bot-items-held-view'
import { botItemsShownReadState, useBotItemsShownRead } from './use-bot-items-shown-list'

const host = vi.hoisted(() => ({ callBotRpc: vi.fn() }))
vi.mock('@/lib/bot-hosts', async (actual) => ({
  ...(await actual<Record<string, unknown>>()),
  callBotRpc: host.callBotRpc
}))
vi.mock('@/lib/bots-changed-window-event', () => ({ onBotsChanged: () => () => {} }))

afterEach(cleanup)

const bot: Bot = {
  id: 'agent-1',
  name: 'Harbor',
  hostId: 'local',
  folder: 'harbor',
  folderWorkspaceId: 'home-1',
  agent: 'claude',
  avatar: null,
  paused: false,
  notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
  members: [],
  slack: null,
  linear: null,
  github: null,
  chatSessionId: null,
  createdAt: 1,
  updatedAt: 1
}
const answer = (number: number) => ({
  items: [makeTestBotItem(number, { status: 'planned' })],
  counts: { planned: 1 },
  seenEventId: 'e0'
})
const NO_READ = { state: 'loading', refreshFailed: false, landed: false, retry: () => {} } as const

it('keeps the last person listed until the picked one lands, and shows a failed read', async () => {
  let landRobin = (_read: unknown): void => {}
  host.callBotRpc.mockImplementation(
    (_bot: unknown, _method: string, params: { person?: string }) =>
      params.person === 'robin'
        ? new Promise((resolve) => (landRobin = resolve))
        : params.person === 'sam'
          ? Promise.reject(new Error('down'))
          : Promise.resolve(answer(1))
  )
  const seen: string[] = []
  const { result } = renderHook(() => {
    const [whose, setWhose] = useState<BotItemsWhose>('owner')
    const latest = useBotItemsShownRead(bot, null, BOT_ITEM_NO_FILTER, whose)
    const state = botItemsShownReadState(latest, NO_READ).state
    const held = useBotItemsHeldView({ latest, whose }, state === 'loading')
    const { read, chatRead } = held.view.latest
    const rows = read?.items.map((item) => item.number).join() ?? 'none'
    seen.push(
      `${held.view.whose} ${chatRead.failed ? 'failed' : rows}${held.isHeld ? ' held' : ''}`
    )
    return (next: BotItemsWhose) => {
      held.hold()
      setWhose(next)
    }
  })
  await waitFor(() => expect(seen.at(-1)).toBe('owner 1'))
  const pick = (whose: BotItemsWhose): void => {
    seen.length = 0
    act(() => result.current(whose))
  }

  pick('person:robin')
  expect(new Set(seen)).toEqual(new Set(['owner 1 held']))
  await act(async () => landRobin(answer(2)))
  expect([...new Set(seen)]).toEqual(['owner 1 held', 'person:robin 2'])

  vi.spyOn(console, 'warn').mockImplementation(() => {})
  pick('person:sam')
  await waitFor(() => expect(seen.at(-1)).toBe('person:sam failed'))
  expect([...new Set(seen)]).toEqual(['person:robin 2 held', 'person:sam failed'])
})
