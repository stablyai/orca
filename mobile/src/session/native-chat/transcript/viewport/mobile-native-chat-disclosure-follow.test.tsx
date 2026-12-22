import { createElement, useLayoutEffect } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, expect, it, vi } from 'vitest'
import {
  MobileNativeChatDisclosureContext,
  useMobileNativeChatDisclosure,
  useMobileNativeChatDisclosures
} from './mobile-native-chat-disclosure-store'
import {
  useMobileNativeChatTailFollow,
  type MobileNativeChatTailFollow
} from './use-mobile-native-chat-tail-follow'

vi.mock('react-native', () => ({
  Platform: { OS: 'ios' },
  View: 'View',
  StyleSheet: { create: (value: unknown) => value }
}))

type Reader = { tail: MobileNativeChatTailFollow; open: (next: boolean) => void }
let reader: Reader | null = null
let renderer: ReactTestRenderer | null = null

function current(): Reader {
  if (!reader) {
    throw new Error('Reader not mounted')
  }
  return reader
}

afterEach(() => {
  act(() => renderer?.unmount())
  reader = null
  renderer = null
})

it('releases native resize-follow before a settled disclosure commits, and follows only after an explicit jump', () => {
  let contentHeight = 2000
  let offset = 0
  const viewportHeight = 780
  const headerTop = 1800
  const list = {
    scrollToOffset: ({ offset: next }: { offset: number }) => {
      offset = Math.max(0, Math.min(next, contentHeight - viewportHeight))
    },
    scrollToEnd: () => {
      offset = contentHeight - viewportHeight
    }
  }
  function Detail({ tail }: { tail: MobileNativeChatTailFollow }) {
    const [, open] = useMobileNativeChatDisclosure('run:settled', false, true)
    reader = { tail, open }
    return null
  }
  function Transcript() {
    const tail = useMobileNativeChatTailFollow({ hasItems: true, scopeKey: 'disclosure-follow' })
    const disclosures = useMobileNativeChatDisclosures('disclosure-follow', tail.releaseFollow)
    useLayoutEffect(() => tail.listProps.ref(list), [tail.listProps.ref])
    return createElement(
      MobileNativeChatDisclosureContext.Provider,
      { value: disclosures },
      createElement(Detail, { tail })
    )
  }
  act(() => {
    renderer = create(createElement(Transcript))
  })
  act(() => current().tail.pinToTailAfterContentResize(390, contentHeight))
  expect(headerTop - offset).toBe(580)

  act(() => {
    current().open(true)
    contentHeight = 6000
    current().tail.pinToTailAfterContentResize(390, contentHeight)
  })
  expect(headerTop - offset).toBe(580)

  act(() => {
    current().tail.recordScrollMetrics({
      contentOffset: { y: offset },
      contentSize: { height: contentHeight },
      layoutMeasurement: { height: viewportHeight }
    })
    contentHeight = 7000
    current().tail.pinToTailAfterContentResize(390, contentHeight)
  })
  expect(headerTop - offset).toBe(580)

  act(() => current().tail.jumpToTail())
  act(() => {
    contentHeight = 7100
    current().tail.pinToTailAfterContentResize(390, contentHeight)
  })
  expect(contentHeight - offset - viewportHeight).toBe(0)
})
