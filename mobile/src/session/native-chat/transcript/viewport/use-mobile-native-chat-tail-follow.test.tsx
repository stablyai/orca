import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, expect, it, vi } from 'vitest'
import {
  useMobileNativeChatTailFollow,
  type MobileNativeChatTailFollow
} from './use-mobile-native-chat-tail-follow'

vi.mock('react-native', () => ({ Platform: { OS: 'web' } }))

let renderer: ReactTestRenderer | null = null
afterEach(() => {
  act(() => renderer?.unmount())
  renderer = null
  vi.useRealTimers()
})

function mount() {
  let tail: MobileNativeChatTailFollow | null = null
  const Probe = ({ turnLive, scopeKey = 'chat' }: { turnLive: boolean; scopeKey?: string }) => {
    tail = useMobileNativeChatTailFollow({ hasItems: true, scopeKey, turnLive })
    return null
  }
  act(() => {
    renderer = create(createElement(Probe, { turnLive: false }))
  })
  const eased: string[] = []
  act(() =>
    tail!.pageListProps.ref({
      scrollToEnd: () => eased.push('jump'),
      scrollToOffset: () => {},
      easeToEnd: () => eased.push('ease'),
      expectSentRow: () => eased.push('expect'),
      forgetSentRow: () => eased.push('forget')
    })
  )
  const setLive = (turnLive: boolean) =>
    act(() => renderer!.update(createElement(Probe, { turnLive })))
  const open = (scopeKey: string) =>
    act(() => renderer!.update(createElement(Probe, { turnLive: false, scopeKey })))
  return { tail: () => tail!, eased, setLive, open }
}

it('keeps a pinned send unfollowed until its turn settles, then follows a reader left at the end', async () => {
  const { tail, eased, setLive } = mount()
  await act(async () => {
    await tail().sendWithPin(async () => {
      tail().pageListProps.onSendPinned()
      return true
    })
  })
  expect(eased).toEqual(['expect'])
  expect(tail().pageListProps.isFollowing()).toBe(false)

  // Reaching the end by hand while the reply streams must not start following it.
  setLive(true)
  act(() => tail().pageListProps.onEndDistance(0, true))
  expect(tail().pageListProps.isFollowing()).toBe(false)

  setLive(false)
  expect(tail().pageListProps.isFollowing()).toBe(true)

  // A send the list never pinned follows the tail, eased.
  act(() => tail().pageListProps.onEndDistance(400, true))
  await act(async () => {
    await tail().sendWithPin(async () => true)
  })
  expect(eased.at(-1)).toBe('ease')
  expect(tail().pageListProps.isFollowing()).toBe(true)
})

it('releases a pin whose send failed or whose turn never starts', async () => {
  vi.useFakeTimers()
  const { tail, eased } = mount()
  const sendPinned = (sent: boolean) =>
    act(async () => {
      await tail().sendWithPin(async () => {
        tail().pageListProps.onSendPinned()
        return sent
      })
    })
  await sendPinned(false)
  expect(eased).toEqual(['expect', 'forget'])
  expect(tail().pageListProps.pinnedTurn()).toBe(false)

  await sendPinned(true)
  expect(tail().pageListProps.pinnedTurn()).toBe(true)
  act(() => {
    vi.advanceTimersByTime(30_000)
  })
  expect(tail().pageListProps.pinnedTurn()).toBe(false)
})

it('goes to a message sent mid-reply that the list did not pin', async () => {
  const { tail, eased, setLive } = mount()
  await act(async () => {
    await tail().sendWithPin(async () => {
      tail().pageListProps.onSendPinned()
      return true
    })
  })
  setLive(true)
  await act(async () => {
    await tail().sendWithPin(async () => true)
  })
  expect(eased).toEqual(['expect', 'expect', 'ease'])
  expect(tail().pageListProps.isFollowing()).toBe(true)
})

it.each(['other', 'chat'])(
  'keeps a later pin in "%s" when an earlier send fails',
  async (scope) => {
    const { tail, eased, open } = mount()
    let fail = () => {}
    let failed: Promise<boolean> | undefined
    act(() => {
      failed = tail().sendWithPin(() => new Promise((resolve) => (fail = () => resolve(false))))
    })
    open(scope)
    await act(async () => {
      await tail().sendWithPin(async () => {
        tail().pageListProps.onSendPinned()
        return true
      })
    })
    await act(async () => {
      fail()
      await failed
    })
    expect(eased).not.toContain('forget')
    expect(tail().pageListProps.pinnedTurn()).toBe(true)
  }
)

it('releases the pin of a failed send after a later send failed without one', async () => {
  const { tail } = mount()
  let fail = () => {}
  let failed: Promise<boolean> | undefined
  act(() => {
    failed = tail().sendWithPin(() => new Promise((resolve) => (fail = () => resolve(false))))
    tail().pageListProps.onSendPinned()
  })
  await act(async () => {
    await tail().sendWithPin(async () => false)
  })
  expect(tail().pageListProps.pinnedTurn()).toBe(true)
  await act(async () => {
    fail()
    await failed
  })
  expect(tail().pageListProps.pinnedTurn()).toBe(false)
})

it('leaves a chat reopened during its send where the reader was', async () => {
  const { tail, eased, open } = mount()
  let land = () => {}
  let landed: Promise<boolean> | undefined
  act(() => {
    landed = tail().sendWithPin(() => new Promise((resolve) => (land = () => resolve(true))))
  })
  open('other')
  open('chat')
  await act(async () => {
    land()
    await landed
  })
  expect(eased).not.toContain('ease')
})
