import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, expect, it, vi } from 'vitest'
import {
  useBotItemActivityFollow,
  type BotItemActivityScrollView
} from './use-bot-item-activity-follow'

const platform = vi.hoisted(() => ({ OS: 'ios' }))
vi.mock('react-native', () => ({ Platform: platform }))

const VIEW_HEIGHT = 600

type Follow = ReturnType<typeof useBotItemActivityFollow>

let renderer: ReactTestRenderer | null = null
let follow: Follow | null = null

afterEach(() => {
  platform.OS = 'ios'
  scopeKey = 'host\0bot\0item-1'
  followOnOpen = true
  act(() => renderer?.unmount())
  renderer = null
  follow = null
})

let scopeKey = 'host\0bot\0item-1'
let followOnOpen = true

function Harness() {
  follow = useBotItemActivityFollow({ scopeKey, hasItems: true, followOnOpen })
  return null
}

/** A scroll view that lands where it is told, as a native one does. */
function fakeScrollView() {
  const view = {
    y: 0,
    contentHeight: 0,
    height: VIEW_HEIGHT,
    scrollTo: ({ y }: { y: number }) => {
      view.y = Math.max(0, Math.min(y, view.contentHeight - view.height))
    },
    scrollToEnd: () => {
      view.y = Math.max(0, view.contentHeight - view.height)
    },
    measureInWindow: (callback: (x: number, y: number, w: number, h: number) => void) =>
      callback(0, 0, 400, view.height)
  } satisfies BotItemActivityScrollView & { y: number; contentHeight: number; height: number }
  return view
}

type FakeScrollView = ReturnType<typeof fakeScrollView>

function event(view: FakeScrollView) {
  return {
    nativeEvent: {
      contentOffset: { y: view.y },
      contentSize: { height: view.contentHeight },
      layoutMeasurement: { height: view.height }
    }
  }
}

/** Where the view lands, reported as its scroll event. */
function settle(view: FakeScrollView) {
  act(() => follow!.onScroll(event(view)))
}

/** The page's activity grows (a new event, a sent comment) and the view reports its new size. */
function grow(view: FakeScrollView, height: number) {
  view.contentHeight = height
  act(() => follow!.onContentSizeChange(400, height))
}

/** The view's own height changes (first layout, the keyboard) and it reports the new size. */
function layout(view: FakeScrollView, height: number) {
  view.height = height
  act(() => follow!.onLayout({ nativeEvent: { layout: { height } } }))
}

function mount() {
  const view = fakeScrollView()
  act(() => {
    renderer = create(createElement(Harness))
  })
  act(() => follow!.ref(view))
  return view
}

function open() {
  const view = mount()
  view.contentHeight = 2000
  layout(view, VIEW_HEIGHT)
  settle(view)
  return view
}

it('opens at the end, follows new activity there, and holds a place the reader scrolled up to', () => {
  const view = open()
  expect(view.y).toBe(2000 - VIEW_HEIGHT)

  grow(view, 2300)
  expect(view.y).toBe(2300 - VIEW_HEIGHT)

  act(() => follow!.tail.beginUserScroll())
  view.y = 500
  settle(view)
  act(() => follow!.tail.endMomentum(event(view)))
  grow(view, 2600)
  expect(view.y).toBe(500)
  expect(follow!.tail.showJumpToTail).toBe(true)

  act(() => follow!.tail.jumpToTail())
  expect(view.y).toBe(2600 - VIEW_HEIGHT)
  grow(view, 2900)
  expect(view.y).toBe(2900 - VIEW_HEIGHT)
})

it('keeps a question it centred in view when new activity lands', () => {
  const view = open()
  // A question just below the view's middle, 100pt tall: centring it leaves the view near the end.
  act(() => follow!.center(200, 100, false))
  settle(view)
  const centred = view.y
  expect(centred).toBe(2000 - VIEW_HEIGHT + 200 - (VIEW_HEIGHT - 100) / 2)

  grow(view, 2400)
  expect(view.y).toBe(centred)
  expect(follow!.tail.showJumpToTail).toBe(true)
})

it('shows no Scroll to latest on a page shorter than the view, sized before its first layout', () => {
  const view = mount()
  grow(view, 300)
  layout(view, VIEW_HEIGHT)
  act(() => follow!.center(0, 100, false))
  expect(follow!.tail.showJumpToTail).toBe(false)
})

it('shows Scroll to latest when the view shrinks (the keyboard) under a reader near the end', () => {
  const view = open()
  act(() => follow!.center(200, 100, false))
  settle(view)
  expect(follow!.tail.showJumpToTail).toBe(false)

  layout(view, 300)
  expect(follow!.tail.showJumpToTail).toBe(true)
})

it('on web, where no drag events come, a scroll up holds its place and a scroll back follows', () => {
  platform.OS = 'web'
  const view = open()
  view.y = 500
  settle(view)
  grow(view, 2300)
  expect(view.y).toBe(500)
  expect(follow!.tail.showJumpToTail).toBe(true)

  view.y = 2300 - VIEW_HEIGHT
  settle(view)
  grow(view, 2600)
  expect(view.y).toBe(2600 - VIEW_HEIGHT)
})

it('on web, centring a question past the end does not take it back to following', () => {
  platform.OS = 'web'
  const view = open()
  view.y = 1000
  settle(view)
  // The question sits low enough that centring it runs into the end.
  act(() => follow!.center(700, 100, false))
  settle(view)
  expect(view.y).toBe(2000 - VIEW_HEIGHT)
  grow(view, 2300)
  expect(view.y).toBe(2000 - VIEW_HEIGHT)

  view.y = 2300 - VIEW_HEIGHT
  settle(view)
  grow(view, 2600)
  expect(view.y).toBe(2600 - VIEW_HEIGHT)
})

/** A web reader scrolls to `y`: the view lands there and says so. */
function readerScrollsTo(view: FakeScrollView, y: number) {
  view.y = y
  settle(view)
}

it("on web, centring on a page shorter than the view leaves reader scrolls the reader's", () => {
  platform.OS = 'web'
  const view = mount()
  grow(view, 300)
  layout(view, VIEW_HEIGHT)
  settle(view)
  act(() => follow!.center(0, 100, false))

  grow(view, 2000)
  readerScrollsTo(view, 2000 - VIEW_HEIGHT)
  grow(view, 2300)
  expect(view.y).toBe(2300 - VIEW_HEIGHT)
})

it('on web, a reader who turns back a smooth centring scroll takes the page back', () => {
  platform.OS = 'web'
  const view = open()
  readerScrollsTo(view, 1000)
  // Headed into the end; the view is caught on its way there, then pushed back up.
  act(() => follow!.center(700, 100, true))
  readerScrollsTo(view, 1100)
  readerScrollsTo(view, 900)

  readerScrollsTo(view, 2000 - VIEW_HEIGHT)
  grow(view, 2300)
  expect(view.y).toBe(2300 - VIEW_HEIGHT)
})

it('on web, Scroll to latest drops a centring scroll still on its way', () => {
  platform.OS = 'web'
  const view = open()
  readerScrollsTo(view, 1000)
  // Headed up to 750; Scroll to latest is tapped before any of its scroll events arrive.
  act(() => follow!.center(0, 100, true))
  act(() => follow!.jumpToTail())

  readerScrollsTo(view, 900)
  grow(view, 2300)
  expect(view.y).toBe(900)
})

it("on web, a centring scroll begun on one item does not claim the next item's scrolls", () => {
  platform.OS = 'web'
  const view = open()
  readerScrollsTo(view, 1000)
  act(() => follow!.center(0, 100, true))
  scopeKey = 'host\0bot\0item-2'
  act(() => renderer!.update(createElement(Harness)))

  readerScrollsTo(view, 900)
  grow(view, 2300)
  expect(view.y).toBe(900)
})

it('does not pin to tail on open when followOnOpen is false and aligns to top or target entry', () => {
  followOnOpen = false
  const view = mount()
  view.contentHeight = 2000
  layout(view, VIEW_HEIGHT)
  expect(view.y).toBe(0)

  act(() => follow!.alignToTop(450, false))
  settle(view)
  expect(view.y).toBe(442)
  grow(view, 2400)
  expect(view.y).toBe(442)

  act(() => follow!.scrollToTop(false))
  settle(view)
  expect(view.y).toBe(0)
})

it('aborts pending async initial entry alignment when user drags before measureInWindow resolves, while keeping explicit alignToTop working', () => {
  followOnOpen = false
  const pendingMeasures: ((x: number, y: number, w: number, h: number) => void)[] = []
  const view = mount()
  view.contentHeight = 2000
  view.measureInWindow = (callback) => {
    pendingMeasures.push(callback)
  }
  const scrollToSpy = vi.spyOn(view, 'scrollTo')
  layout(view, VIEW_HEIGHT)

  // Initial entry alignment begins measuring asynchronously.
  act(() => follow!.applyInitialScroll({ kind: 'entry', y: 450 }))
  expect(pendingMeasures).toHaveLength(1)

  // Reader drags before measureInWindow completes.
  act(() => follow!.beginUserScroll())
  view.y = 300
  settle(view)

  // Stale initial measurement resolves and must not override the reader's position.
  act(() => pendingMeasures.shift()!(0, 0, 400, VIEW_HEIGHT))
  expect(scrollToSpy).not.toHaveBeenCalled()
  expect(view.y).toBe(300)

  // Explicit alignToTop after user scroll must still work.
  act(() => follow!.alignToTop(600, false))
  expect(pendingMeasures).toHaveLength(1)
  act(() => pendingMeasures.shift()!(0, 0, 400, VIEW_HEIGHT))
  expect(scrollToSpy).toHaveBeenCalledTimes(1)
  expect(view.y).toBe(892)
})

it('on web, a user scroll cancels a pending initial entry scroll without false-firing on programmatic scrolls', () => {
  platform.OS = 'web'
  followOnOpen = false
  const view = mount()
  view.contentHeight = 2000
  layout(view, VIEW_HEIGHT)

  // Zero-delta initial scroll and programmatic scrollToTop must not mark user scroll.
  settle(view)
  act(() => follow!.scrollToTop(false))
  settle(view)

  // Programmatic initial bottom scroll must not mark user scroll either.
  act(() => follow!.applyInitialScroll({ kind: 'bottom' }))
  settle(view)
  expect(view.y).toBe(2000 - VIEW_HEIGHT)
  expect(follow!.userScrolled).toBe(false)

  // Because none of the above were user scrolls, initial entry scroll still applies.
  act(() => follow!.applyInitialScroll({ kind: 'entry', y: -500 }))
  settle(view)
  expect(view.y).toBe(892)

  // Switch to a fresh scope where the web reader scrolls manually before initial entry scroll runs.
  scopeKey = 'host\0bot\0item-2'
  act(() => renderer!.update(createElement(Harness)))
  view.y = 0
  settle(view)
  readerScrollsTo(view, 350)

  const scrollToSpy = vi.spyOn(view, 'scrollTo')
  act(() => follow!.applyInitialScroll({ kind: 'entry', y: 800 }))
  expect(scrollToSpy).not.toHaveBeenCalled()
  expect(view.y).toBe(350)
})

it('re-arms tail follow when followOnOpen resolves from false to true before any user scroll', () => {
  followOnOpen = false
  const view = mount()
  view.contentHeight = 2000
  layout(view, VIEW_HEIGHT)
  expect(view.y).toBe(0)

  // Async storage resolved to 'bottom' before the reader touched the view.
  followOnOpen = true
  act(() => renderer!.update(createElement(Harness)))
  settle(view)
  expect(view.y).toBe(2000 - VIEW_HEIGHT)
  grow(view, 2300)
  expect(view.y).toBe(2300 - VIEW_HEIGHT)

  // On a new scope where the user scrolls while waiting, resolving to 'bottom' must not yank them.
  followOnOpen = false
  scopeKey = 'host\0bot\0item-2'
  act(() => renderer!.update(createElement(Harness)))
  view.y = 0
  act(() => follow!.beginUserScroll())
  view.y = 250
  settle(view)
  followOnOpen = true
  act(() => renderer!.update(createElement(Harness)))
  expect(view.y).toBe(250)
})

it('marks userScrolled on jumpToTail and center so pending initial measureInWindow callbacks and later applyInitialScroll do not pull back', () => {
  followOnOpen = false
  const pendingMeasures: ((x: number, y: number, w: number, h: number) => void)[] = []
  const view = mount()
  view.contentHeight = 2000
  view.measureInWindow = (callback) => {
    pendingMeasures.push(callback)
  }
  const scrollToSpy = vi.spyOn(view, 'scrollTo')
  layout(view, VIEW_HEIGHT)
  expect(follow!.userScrolled).toBe(false)

  // Initial entry alignment begins measuring asynchronously; tapping Scroll to latest cancels it.
  act(() => follow!.applyInitialScroll({ kind: 'entry', y: 450 }))
  expect(pendingMeasures).toHaveLength(1)
  act(() => follow!.jumpToTail())
  expect(follow!.userScrolled).toBe(true)
  expect(view.y).toBe(2000 - VIEW_HEIGHT)
  act(() => pendingMeasures.shift()!(0, 0, 400, VIEW_HEIGHT))
  expect(scrollToSpy).not.toHaveBeenCalled()
  act(() => follow!.applyInitialScroll({ kind: 'top' }))
  expect(scrollToSpy).not.toHaveBeenCalled()

  // Fresh scope: quote jump (center) cancels a pending initial measureInWindow callback and lands on the quote.
  scopeKey = 'host\0bot\0item-2'
  act(() => renderer!.update(createElement(Harness)))
  expect(follow!.userScrolled).toBe(false)
  view.y = 0
  settle(view)
  scrollToSpy.mockClear()

  act(() => follow!.applyInitialScroll({ kind: 'entry', y: 450 }))
  act(() => follow!.center(700, 100, false))
  expect(follow!.userScrolled).toBe(true)
  expect(pendingMeasures).toHaveLength(2)

  // Stale initial measurement resolves first and is ignored.
  act(() => pendingMeasures.shift()!(0, 0, 400, VIEW_HEIGHT))
  expect(scrollToSpy).not.toHaveBeenCalled()

  // The quote jump's own measurement resolves and scrolls to center the quote.
  act(() => pendingMeasures.shift()!(0, 0, 400, VIEW_HEIGHT))
  expect(scrollToSpy).toHaveBeenCalledTimes(1)
  expect(view.y).toBe(450)
})
