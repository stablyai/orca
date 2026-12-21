// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render } from '@testing-library/react'
import { createRef } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { BotGroupMessage } from '../../../../shared/bots/bot-group'
import type { NativeChatMessage } from '../../../../shared/native-chat/native-chat-types'
import { BotGroupMessageRail } from './BotGroupMessageRail'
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
        group={{ id: 'g', hostId: 'local' }}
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
        leaveEnd={() => undefined}
        onPendingChange={onPendingChange}
      />
    </div>
  )
  const rail = view.container.querySelector('[data-native-chat-rail]')!
  await act(async () => {
    fireEvent.pointerOver(rail, { pointerType: 'mouse' })
    fireEvent.pointerEnter(rail, { pointerType: 'mouse' })
  })
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 400))
  })
  const rows = Array.from(
    view.container.querySelectorAll<HTMLElement>('[data-native-chat-rail-panel] .jump-palette-item')
  )
  const older = rows.find((row) => row.textContent?.includes('older 1'))
  expect(older).toBeTruthy()
  await act(async () => {
    fireEvent.click(older!)
  })
  expect(onPendingChange).toHaveBeenLastCalledWith(true)
  const tick = view.container.querySelector('[data-native-chat-rail-tick="m1"]')
  expect(tick?.getAttribute('aria-busy')).toBe('true')
})
