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
  expect(botItemFitsWithoutScrolling(400, 600)).toBe(true)
  expect(botItemFitsWithoutScrolling(680, 600)).toBe(true)
  expect(botItemFitsWithoutScrolling(681, 600)).toBe(false)
})

it('does not defer when the preference is disabled', () => {
  enabled = false
  mount()
  expect(reveal!.deferred).toBe(false)
})

it('auto-reveals immediately when the page fits without scrolling', () => {
  mount()
  expect(reveal!.deferred).toBe(true)

  act(() => {
    reveal!.recordLayout(600)
    reveal!.recordContentSize(420)
  })
  expect(reveal!.deferred).toBe(false)
})

it('stays deferred on a scrollable page until the reader scrolls to the bottom, then stays latched', () => {
  mount()
  act(() => {
    reveal!.recordLayout(600)
    reveal!.recordContentSize(2000)
  })
  expect(reveal!.deferred).toBe(true)

  // Reading above the bottom keeps choices collapsed.
  act(() => reveal!.recordScroll(metrics(200, 2000)))
  expect(reveal!.deferred).toBe(true)

  // Scrolling to within 80px of the bottom reveals choices.
  act(() => reveal!.recordScroll(metrics(1350, 2000)))
  expect(reveal!.deferred).toBe(false)

  // Viewport shrinking when the choices card expands does not re-collapse it.
  act(() => reveal!.recordLayout(300))
  act(() => reveal!.recordScroll(metrics(1350, 2000, 300)))
  expect(reveal!.deferred).toBe(false)
})

it('keeps a scrollable page collapsed on programmatic initial scroll at bottom until user interaction', () => {
  mount()
  act(() => {
    reveal!.recordLayout(600)
    reveal!.recordContentSize(2000)
    // Programmatic tail pin lands at bottom without prior above-bottom reading or user drag.
    reveal!.recordScroll(metrics(1400, 2000))
  })
  expect(reveal!.deferred).toBe(true)

  // A user scroll ending at the bottom reveals the choices.
  act(() => reveal!.recordUserScrollEnd(metrics(1400, 2000)))
  expect(reveal!.deferred).toBe(false)
})

it('allows manual expansion before scrolling to the bottom', () => {
  mount()
  act(() => {
    reveal!.recordLayout(600)
    reveal!.recordContentSize(2000)
  })
  expect(reveal!.deferred).toBe(true)

  act(() => reveal!.reveal())
  expect(reveal!.deferred).toBe(false)
})

it('resets reveal state and cached dimensions when switching items', () => {
  mount()
  act(() => {
    reveal!.recordLayout(600)
    reveal!.recordContentSize(400)
  })
  expect(reveal!.deferred).toBe(false)

  // Switching to another item starts deferred until the new item is measured.
  itemKey = 'host\0bot\0item-2'
  askId = 'e2'
  rerender()
  expect(reveal!.deferred).toBe(true)

  act(() => {
    reveal!.recordLayout(600)
    reveal!.recordContentSize(1800)
  })
  expect(reveal!.deferred).toBe(true)
})

it('resets on a new ask for the same item, while still auto-revealing an already-measured short item', () => {
  mount()
  act(() => {
    reveal!.recordLayout(600)
    reveal!.recordContentSize(400)
  })
  expect(reveal!.deferred).toBe(false)

  // A new ask on the same short item auto-reveals immediately using the known dimensions.
  askId = 'e2'
  rerender()
  expect(reveal!.deferred).toBe(false)

  // On a long item, a new ask resets back to deferred.
  act(() => reveal!.recordContentSize(2000))
  askId = 'e3'
  rerender()
  expect(reveal!.deferred).toBe(true)
})

it('immediately stops deferring if the preference is toggled off while open', () => {
  mount()
  act(() => {
    reveal!.recordLayout(600)
    reveal!.recordContentSize(2000)
  })
  expect(reveal!.deferred).toBe(true)

  enabled = false
  rerender()
  expect(reveal!.deferred).toBe(false)
})
