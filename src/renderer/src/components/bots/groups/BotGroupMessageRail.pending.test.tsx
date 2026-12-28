// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, renderHook } from '@testing-library/react'
import { createRef } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { BotGroupMessage } from '../../../../../shared/bots/groups/bot-group'
import type { NativeChatMessage } from '../../../../../shared/native-chat/native-chat-types'
import {
  BotGroupMessageRail,
  useBotGroupSendJumpGuard,
  type BotGroupMessageRailHandle
} from './BotGroupMessageRail'
import type { BotGroupMessageListHandle } from './BotGroupMessageList'

vi.mock('@/lib/bot-group-rpc', () => ({
  // Older history never arrives, so a pick of an older post stays pending.
  callBotGroupRpc: async () => ({
    messages: [1, 2, 3].map((sequence) => ({
      id: `m${sequence}`,
      groupId: 'g',
      sequence,
      author: { kind: 'owner' },
      text: `older ${sequence}`,
      createdAt: sequence,
      turns: []
    })),
    hasEarlier: false
  })
}))

const owner = { kind: 'owner' } as const
const loaded: BotGroupMessage[] = [41, 42, 43].map((sequence) => ({
  id: `m${sequence}`,
  groupId: 'g',
  sequence,
  author: owner,
  text: `post ${sequence}`,
  createdAt: sequence,
  turns: []
}))
const ownerRows = new Map<string, NativeChatMessage>(
  loaded.map((message) => [
    message.id,
    {
      id: message.id,
      role: 'user',
      blocks: [{ type: 'text', text: message.text }],
      timestamp: message.createdAt,
      source: 'transcript'
    }
  ])
)

beforeEach(() => {
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(800)
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(900)
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(400)
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 800, 900))
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

it('reports a pending older-history jump so the room can offer to cancel it at the live end', async () => {
  const scrollRef = createRef<HTMLDivElement>()
  const listRef = { current: { scrollToMessage: () => true, rowTop: () => 0 } }
  const onPendingChange = vi.fn()
  const view = render(
    <div ref={scrollRef} data-native-chat-scroll>
      <BotGroupMessageRail
        roomId="room"
        group={{ id: 'g', hostId: 'local', members: [] }}
        threadId={undefined}
        messages={loaded}
        ownerRows={ownerRows}
        loaded={loaded}
        replies={[]}
        hasEarlier
        loadEarlier={() => new Promise(() => undefined)}
        isVisible
        scrollRef={scrollRef as React.RefObject<HTMLDivElement | null>}
        listRef={listRef as unknown as React.RefObject<BotGroupMessageListHandle | null>}
        onPendingChange={onPendingChange}
      />
    </div>
  )
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 400))
  })
  const older = view.container.querySelector('[data-native-chat-rail-tick="m1"]')
  expect(older).toBeTruthy()
  await act(async () => {
    fireEvent.click(older!)
  })
  expect(onPendingChange).toHaveBeenLastCalledWith(true)
  const tick = view.container.querySelector('[data-native-chat-rail-tick="m1"]')
  expect(tick?.getAttribute('aria-busy')).toBe('true')
})

it('lets a send tell a rail pick made after it was submitted from the jump it cancelled', async () => {
  const scrollRef = createRef<HTMLDivElement>()
  const listRef = { current: { scrollToMessage: () => true, rowTop: () => 0 } }
  const railRef = createRef<BotGroupMessageRailHandle>()
  const onPendingChange = vi.fn()
  const view = render(
    <div ref={scrollRef} data-native-chat-scroll>
      <BotGroupMessageRail
        ref={railRef}
        roomId="room"
        group={{ id: 'g', hostId: 'local', members: [] }}
        threadId={undefined}
        messages={loaded}
        ownerRows={ownerRows}
        loaded={loaded}
        replies={[]}
        hasEarlier
        loadEarlier={() => new Promise(() => undefined)}
        isVisible
        scrollRef={scrollRef as React.RefObject<HTMLDivElement | null>}
        listRef={listRef as unknown as React.RefObject<BotGroupMessageListHandle | null>}
        onPendingChange={onPendingChange}
      />
    </div>
  )
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 400))
  })
  const pickOlder = async (id: string): Promise<void> => {
    const tick = view.container.querySelector(`[data-native-chat-rail-tick="${id}"]`)
    expect(tick).toBeTruthy()
    await act(async () => {
      fireEvent.click(tick!)
    })
  }

  // A jump is paging when the reader submits; submitting cancels it.
  await pickOlder('m1')
  expect(onPendingChange).toHaveBeenLastCalledWith(true)
  act(() => railRef.current!.cancelJump())
  const submittedSerial = railRef.current!.jumpSerial()
  expect(onPendingChange).toHaveBeenLastCalledWith(false)

  // No pick since submitting: the send finishing still returns to latest as before.
  expect(railRef.current!.jumpSerial()).toBe(submittedSerial)

  // The reader picks an older post while the send is in flight.
  await pickOlder('m2')
  expect(onPendingChange).toHaveBeenLastCalledWith(true)
  expect(railRef.current!.jumpSerial()).not.toBe(submittedSerial)
  // The room leaves that newer jump alone, so it stays pending.
  expect(
    view.container.querySelector('[data-native-chat-rail-tick="m2"]')?.getAttribute('aria-busy')
  ).toBe('true')
})

it('keeps a rail pick made after a send was submitted when that send finishes', () => {
  let serial = 0
  const rail = {
    cancelJump: vi.fn(() => {
      serial += 1
    }),
    jumpSerial: () => serial
  }
  const jumpToLatest = vi.fn()
  const { result } = renderHook(() => useBotGroupSendJumpGuard({ current: rail }, jumpToLatest))

  // Submitting cancels the jump active then and returns to latest.
  result.current.onSubmitted()
  expect(rail.cancelJump).toHaveBeenCalledTimes(1)
  expect(jumpToLatest).toHaveBeenCalledTimes(1)

  // No rail pick since submitting: finishing the send returns to latest as before.
  result.current.onSent()
  expect(rail.cancelJump).toHaveBeenCalledTimes(2)
  expect(jumpToLatest).toHaveBeenCalledTimes(2)

  // The reader picks an older post after submitting, while the send is still in flight.
  result.current.onSubmitted()
  serial += 1
  rail.cancelJump.mockClear()
  jumpToLatest.mockClear()
  result.current.onSent()
  expect(rail.cancelJump).not.toHaveBeenCalled()
  expect(jumpToLatest).not.toHaveBeenCalled()
})
