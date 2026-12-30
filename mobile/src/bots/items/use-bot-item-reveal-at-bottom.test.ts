import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, expect, it, vi } from 'vitest'
import {
  botItemFitsWithoutScrolling,
  useBotItemRevealAtBottom
} from './use-bot-item-reveal-at-bottom'

vi.mock('react-native', () => ({ Platform: { OS: 'ios' } }))

type Reveal = ReturnType<typeof useBotItemRevealAtBottom>

let renderer: ReactTestRenderer | null = null
let reveal: Reveal | null = null
let enabled = true
let itemKey = 'host\0bot\0item-1'
let askId: string | null = 'e1'

function Harness() {
  reveal = useBotItemRevealAtBottom({ enabled, itemKey, askId })
  return null
}

function mount() {
  act(() => {
    renderer = create(createElement(Harness))
  })
}

function rerender() {
  act(() => {
    renderer!.update(createElement(Harness))
  })
}

function metrics(y: number, contentHeight: number, viewHeight = 600) {
  return {
    contentOffset: { y },
    contentSize: { height: contentHeight },
    layoutMeasurement: { height: viewHeight }
  }
}

afterEach(() => {
  enabled = true
  itemKey = 'host\0bot\0item-1'
  askId = 'e1'
  act(() => renderer?.unmount())
  renderer = null
  reveal = null
})

it('treats content within bottom slop of the viewport as fitting without scrolling', () => {
  expect(botItemFitsWithoutScrolling(0, 600)).toBe(false)
  expect(botItemFitsWithoutScrolling(400, 0)).toBe(false)
  expect(botItemFitsWithoutScrolling(680, 600)).toBe(true)
  expect(botItemFitsWithoutScrolling(681, 600)).toBe(false)
})

it('keeps scrollable pages collapsed until user scrolls to bottom, and latches after reveal', () => {
  mount()
  act(() => {
    reveal!.recordLayout(600)
    reveal!.recordContentSize(2000)
    reveal!.recordScroll(metrics(1400, 2000))
  })
  expect(reveal!.deferred).toBe(true)

  act(() => reveal!.recordScroll(metrics(200, 2000)))
  expect(reveal!.deferred).toBe(true)

  act(() => reveal!.recordScroll(metrics(1350, 2000)))
  expect(reveal!.deferred).toBe(false)

  act(() => {
    reveal!.recordLayout(300)
    reveal!.recordScroll(metrics(1350, 2000, 300))
  })
  expect(reveal!.deferred).toBe(false)
})

it('resets cached content height on a new ask for the same item so a taller new ask stays deferred', () => {
  mount()
  act(() => {
    reveal!.recordLayout(600)
    reveal!.recordContentSize(400)
  })
  expect(reveal!.deferred).toBe(false)

  askId = 'e2'
  rerender()
  expect(reveal!.deferred).toBe(true)

  act(() => reveal!.recordContentSize(2000))
  expect(reveal!.deferred).toBe(true)

  askId = 'e3'
  rerender()
  expect(reveal!.deferred).toBe(true)
  act(() => reveal!.recordContentSize(450))
  expect(reveal!.deferred).toBe(false)
})
