// @vitest-environment happy-dom
import { beforeEach, expect, it, vi } from 'vitest'
import type { NativeChatMessage } from '../../../../../../src/shared/native-chat/native-chat-types'
import { mobileNativeChatRowId } from './mobile-native-chat-reading-place'
import { createMobileNativeChatSendPin } from './mobile-native-chat-send-pin'

vi.mock('react-native', () => ({ Easing: { bezier: () => (t: number) => t } }))
vi.mock('../../../../platform/accessibility/use-reduced-motion.web', () => ({
  readReduceMotion: () => true
}))

let box: HTMLElement
beforeEach(() => {
  document.body.innerHTML = '<div><div id="rows"></div></div>'
  box = document.getElementById('rows')!
})

function mount() {
  let keys: string[] = []
  const onPinned = vi.fn()
  const scroller = {
    scrollTop: 0,
    scrollHeight: 800,
    clientHeight: 600,
    getBoundingClientRect: () => ({ top: 0, bottom: 600 })
  }
  const pin = createMobileNativeChatSendPin({
    rowBox: () => box,
    scroller: () => scroller,
    latest: () => ({
      rows: keys.map((id): NativeChatMessage => ({
        id,
        role: 'user',
        blocks: [],
        timestamp: null,
        source: 'transcript'
      })),
      keys,
      first: 0,
      // A saved message takes a new key, and its echo's key leads nowhere.
      rowKeys: { scope: 'chat', current: (key) => (keys.includes(key) ? key : undefined) }
    }),
    write: () => {},
    resting: () => true,
    turnLive: () => true,
    onPinned,
    onSettled: () => {},
    anchorWindow: () => {}
  })
  const draw = (next: string[]) => {
    keys = next
    box.replaceChildren(
      ...next.map((key, at) => {
        const row = document.createElement('div')
        row.getBoundingClientRect = () => new DOMRect(0, at * 100, 300, 100)
        row.setAttribute('data-testid', mobileNativeChatRowId(key))
        return row
      })
    )
    pin.layout(scroller)
  }
  return { pin, draw, onPinned }
}

it('pins the new message, not an earlier one saved under a new key while it waits', () => {
  const { pin, draw, onPinned } = mount()
  draw(['first-pending'])
  pin.expect()
  draw(['first-saved'])
  expect(onPinned).not.toHaveBeenCalled()

  draw(['first-saved', 'second-pending'])
  expect(onPinned).toHaveBeenCalledTimes(1)
})

it('pins a message drawn in the same commit that saves the earlier one', () => {
  const { pin, draw, onPinned } = mount()
  draw(['first-pending'])
  pin.expect()
  draw(['first-saved', 'second-pending'])
  expect(onPinned).toHaveBeenCalledTimes(1)
})

it('holds the sent message, not the earlier one, while a mid-reply send is redrawn under a new key', () => {
  const { pin, draw } = mount()
  const room = () => box.parentElement!.style.minHeight
  draw(['first'])
  pin.expect()
  draw(['first', 'second-echo'])
  expect(room()).toBe('700px')

  draw(['first'])
  expect(room()).toBe('700px')

  draw(['new-first-page', 'first', 'second-queued'])
  expect(room()).toBe('800px')
})

it('waits for the new message when an earlier one is redrawn after it was sent', () => {
  const { pin, draw, onPinned } = mount()
  draw(['first', 'second-echo'])
  pin.expect()
  draw(['first'])
  draw(['first', 'second-queued'])
  expect(onPinned).not.toHaveBeenCalled()

  draw(['first', 'second-queued', 'third-echo'])
  expect(onPinned).toHaveBeenCalledTimes(1)
})
