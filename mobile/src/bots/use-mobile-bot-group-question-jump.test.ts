import { createElement, type ComponentProps } from 'react'
import type { HostInstance, ScrollViewInstance } from 'react-native'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { expect, it, vi } from 'vitest'
import {
  earlierBotGroupPage,
  type BotGroupTranscript
} from '../../../src/shared/bots/groups/bot-group-transcript'
import {
  useMobileBotGroupQuestionJump,
  type LoadEarlier
} from './use-mobile-bot-group-question-jump'

const page = (hasEarlier: boolean): BotGroupTranscript => ({
  group: {
    id: 'room',
    hostId: 'local',
    name: 'Cafe',
    folder: 'cafe',
    folderWorkspaceId: 'cafe',
    replyMode: { kind: 'all' },
    revision: 1,
    members: [],
    createdAt: 1
  },
  messages: [],
  hasEarlier
})

it('loads earlier pages until the question is drawn, goes there once, and stops when a load fails, the reader scrolls or the group changes', async () => {
  const load = vi.fn<LoadEarlier>(() => new Promise(() => {}))
  const release = vi.fn()
  const scrollTo = vi.fn()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the jump uses only these two members.
  const scroll = { getInnerViewRef: () => ({}), scrollTo } as unknown as ScrollViewInstance
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the jump only measures the row.
  const row = {
    measureLayout: (_content: unknown, done: (x: number, y: number) => void) => done(0, 320)
  } as unknown as HostInstance
  const scrollRef = { current: scroll }
  let room!: ReturnType<typeof useMobileBotGroupQuestionJump>
  function Room({ data, id = 'room' }: { data: BotGroupTranscript; id?: string }) {
    room = useMobileBotGroupQuestionJump(scrollRef, id, data, load, release)
    return null
  }
  const at = (props: ComponentProps<typeof Room>) => createElement(Room, props)
  let view!: ReactTestRenderer
  act(() => {
    view = create(at({ data: page(true) }))
  })
  act(() => room.jump.open('slow'))
  expect(load).toHaveBeenCalledTimes(1)
  act(() => view.update(at({ data: page(true) })))
  expect(load).toHaveBeenCalledTimes(2)
  room.jump.drawn('slow', row)
  act(() => view.update(at({ data: page(true) })))
  act(() => view.update(at({ data: page(true) })))
  expect(scrollTo.mock.calls).toEqual([[{ y: 320, animated: false }]])
  expect(release).toHaveBeenCalledTimes(1)
  act(() => room.jump.open('older'))
  expect(load).toHaveBeenCalledTimes(3)
  room.cancel()
  act(() => view.update(at({ data: page(true) })))
  expect(load).toHaveBeenCalledTimes(3)
  // Offline: the next message must not take up the jump again.
  load.mockResolvedValueOnce(false)
  await act(async () => room.jump.open('older'))
  act(() => view.update(at({ data: page(true) })))
  expect(load).toHaveBeenCalledTimes(4)
  // The room had moved past the page: nothing changed, so it is asked for again.
  load.mockResolvedValueOnce(true)
  await act(async () => room.jump.open('older'))
  expect(load).toHaveBeenCalledTimes(6)
  act(() => view.update(at({ data: page(true), id: 'other' })))
  act(() => view.update(at({ data: page(true), id: 'other' })))
  expect(load).toHaveBeenCalledTimes(6)
  // A page read since a member joined is refused every time, so it is not asked for again.
  const { group, ...rest } = page(true)
  const members = [{ botId: 'juno', sessionId: 'bot-group-member-juno' }]
  const read = vi.fn(async () => ({ ...rest, group: { ...group, members, revision: 2 } }))
  const earlier = earlierBotGroupPage(read, vi.fn(), vi.fn(), () => read.mock.calls.length < 9)
  load.mockImplementation(() => earlier(page(true)))
  await act(async () => room.jump.open('older'))
  expect(read).toHaveBeenCalledTimes(1)
  act(() => view.unmount())
})
