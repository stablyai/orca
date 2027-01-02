// @vitest-environment happy-dom
import type { NativeChatMessage } from '#shared/native-chat/native-chat-types'
import { afterEach, expect, it, vi } from 'vitest'
import { createMobileNativeChatSendPin } from './mobile-native-chat-send-pin'
import { mobileNativeChatRowId, type CommittedChatRows } from './mobile-native-chat-user-rows'

vi.mock('react-native', () => ({
  Easing: { bezier: () => (t: number) => t }
}))

function userMessage(id: string): NativeChatMessage {
  return {
    id,
    role: 'user',
    blocks: [{ type: 'text', text: id }],
    timestamp: 0,
    source: 'transcript'
  }
}

function pinFixture(options: {
  rowPaddingTop: number
  contentPaddingTop: number
  aboveInContent: number
  clientHeight: number
  initialScrollTop: number
}) {
  const { rowPaddingTop, contentPaddingTop, aboveInContent, clientHeight, initialScrollTop } =
    options
  let nowMs = 1_000
  vi.spyOn(performance, 'now').mockImplementation(() => nowMs)
  const rafs: FrameRequestCallback[] = []
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
    rafs.push(cb)
    return rafs.length
  })
  vi.stubGlobal('cancelAnimationFrame', vi.fn())

  const content = document.createElement('div')
  content.style.paddingTop = `${contentPaddingTop}px`
  document.body.append(content)
  const box = document.createElement('div')
  content.append(box)
  const sentRow = document.createElement('div')
  sentRow.setAttribute('data-testid', mobileNativeChatRowId('u2'))
  sentRow.style.paddingTop = `${rowPaddingTop}px`
  box.append(sentRow)

  let scrollTop = initialScrollTop
  const scroller = {
    get scrollTop() {
      return scrollTop
    },
    set scrollTop(value: number) {
      scrollTop = value
    },
    get scrollHeight() {
      return Number.parseFloat(content.style.minHeight) || aboveInContent + 120
    },
    clientHeight,
    getBoundingClientRect: () => ({ top: 0, bottom: clientHeight })
  }
  const contentTop = () => clientHeight - scroller.scrollHeight - scrollTop
  content.getBoundingClientRect = () => new DOMRect(0, contentTop(), 320, scroller.scrollHeight)
  sentRow.getBoundingClientRect = () =>
    new DOMRect(0, contentTop() + aboveInContent, 320, rowPaddingTop + 44)

  let latest: CommittedChatRows = {
    rows: [userMessage('u1')],
    keys: ['u1'],
    first: 0,
    rowKeys: { scope: 's', current: (key) => key }
  }
  const pin = createMobileNativeChatSendPin({
    rowBox: () => box,
    scroller: () => scroller,
    latest: () => latest,
    write: (s, top) => {
      s.scrollTop = Math.min(0, Math.max(s.clientHeight - s.scrollHeight, top))
    },
    resting: () => false,
    turnLive: () => true,
    onPinned: () => {},
    onSettled: () => {},
    onGone: () => {},
    anchorWindow: () => {}
  })

  return {
    content,
    sentRow,
    scroller,
    pin,
    sendAndSettle: () => {
      pin.expect()
      latest = {
        rows: [userMessage('u1'), userMessage('u2')],
        keys: ['u1', 'u2'],
        first: 0,
        rowKeys: { scope: 's', current: (key) => key }
      }
      pin.layout(scroller)
      nowMs += 2_000
      while (rafs.length > 0) {
        const next = rafs.shift()
        next?.(nowMs)
      }
    }
  }
}

afterEach(() => {
  document.body.innerHTML = ''
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

it('reserves and settles past newTurn paddingTop so the previous action bar clears the header', () => {
  const f = pinFixture({
    rowPaddingTop: 32,
    contentPaddingTop: 16,
    aboveInContent: 400,
    clientHeight: 700,
    initialScrollTop: 0
  })
  f.sendAndSettle()

  expect(f.content.style.minHeight).toBe('1116px')
  expect(f.sentRow.getBoundingClientRect().top).toBe(f.scroller.getBoundingClientRect().top - 16)
})

it('keeps first-row placement unchanged when row paddingTop is 0', () => {
  const f = pinFixture({
    rowPaddingTop: 0,
    contentPaddingTop: 16,
    aboveInContent: 16,
    clientHeight: 700,
    initialScrollTop: 0
  })
  f.sendAndSettle()

  expect(f.content.style.minHeight).toBe('700px')
  expect(f.sentRow.getBoundingClientRect().top).toBe(f.scroller.getBoundingClientRect().top + 16)
})
