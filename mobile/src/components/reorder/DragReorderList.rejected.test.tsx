// @vitest-environment happy-dom
import { createElement } from 'react'
import { act, create } from 'react-test-renderer'
import { expect, it, vi } from 'vitest'
import type { AnimatedRef, SharedValue } from 'react-native-reanimated'
import type Animated from 'react-native-reanimated'
import { DragReorderList } from './DragReorderList'
import type { DragSharedState } from './DragReorderRow'
import type { DragReorderPositions } from './drag-reorder-positions'

const sharedValues: { current: SharedValue<DragReorderPositions>[] } = { current: [] }

vi.mock('./drag-reorder-scroll-lock', () => import('./drag-reorder-scroll-lock.web'))
vi.mock('react-native', () => ({ View: 'View' }))

function TestRow(props: {
  shared: DragSharedState
  rowKey: string
  onCommit: (keys: string[], movedId: string, dragged: boolean) => void
  onAccessibilityMove: (key: string, delta: number) => void
}) {
  sharedValues.current.push(props.shared.positions)
  return null
}

vi.mock('./DragReorderRow', () => ({ DragReorderRow: TestRow }))

vi.mock('react-native-reanimated', () => ({
  default: {},
  measure: () => null,
  runOnJS: (fn: (...args: unknown[]) => unknown) => fn,
  runOnUI: (fn: (...args: unknown[]) => unknown) => fn,
  scrollTo: () => {},
  useAnimatedRef: () => ({ current: null }),
  useDerivedValue: (fn: () => unknown) => ({
    get value() {
      return fn()
    }
  }),
  useFrameCallback: () => ({ setActive: () => {} }),
  useSharedValue: <T,>(value: T): SharedValue<T> => sharedValue(value)
}))

function sharedValue<T>(initial: T): SharedValue<T> {
  return {
    value: initial,
    get() {
      return this.value
    },
    set(value) {
      function isUpdater(input: T | ((current: T) => T)): input is (current: T) => T {
        return typeof input === 'function'
      }
      this.value = isUpdater(value) ? value(this.value) : value
    },
    addListener: () => {},
    removeListener: () => {},
    modify(modifier) {
      if (modifier) {
        this.value = modifier(this.value)
      }
    }
  }
}

function scrollRef(): AnimatedRef<Animated.ScrollView> {
  return Object.assign(() => new HTMLElement(), {
    current: null,
    observe: () => () => {}
  })
}

function positions(): Record<string, number> {
  return sharedValues.current[0]!.value
}

function renderReorder(
  onReorder: (keys: string[]) => boolean | Promise<boolean>,
  {
    rowPresentation,
    items = ['A', 'B']
  }: { rowPresentation?: 'plain' | 'grouped' | 'settings'; items?: string[] } = {}
) {
  sharedValues.current = []
  const list = document.createElement('div')
  let root: ReturnType<typeof create>
  act(() => {
    root = create(
      createElement(DragReorderList<string>, {
        items,
        itemKey: (key: string) => key,
        rowHeight: 40,
        scrollRef: scrollRef(),
        scrollOffsetY: sharedValue(0),
        scrollContentHeight: sharedValue(items.length * 40),
        renderRow: () => null,
        rowPresentation,
        liftFromRow: rowPresentation !== undefined,
        onReorder
      }),
      { createNodeMock: () => list }
    )
  })
  const row = root!.root.findAllByType(TestRow)[0]!
  return { list, row, unmount: () => act(() => root!.unmount()) }
}

it('restores a rejected drag and the matching accessibility action', async () => {
  let resolveFirst: ((saved: boolean) => void) | undefined
  const { row, unmount } = renderReorder(
    () => new Promise<boolean>((resolve) => (resolveFirst = resolve))
  )
  act(() => row.props.onCommit(['B', 'A'], 'B', true))
  expect(positions()).toEqual({ B: 0, A: 1 })
  await act(async () => {
    resolveFirst?.(false)
    await Promise.resolve()
  })
  expect(positions()).toEqual({ A: 0, B: 1 })

  act(() => row.props.onAccessibilityMove('A', 1))
  expect(positions()).toEqual({ B: 0, A: 1 })
  await act(async () => {
    resolveFirst?.(false)
    await Promise.resolve()
  })
  expect(positions()).toEqual({ A: 0, B: 1 })
  unmount()
})

it('keeps a newer accepted order when an older rejection resolves', async () => {
  const resolutions: ((saved: boolean) => void)[] = []
  const { row, unmount } = renderReorder(
    () => new Promise<boolean>((resolve) => resolutions.push(resolve)),
    { items: ['A', 'B', 'C'] }
  )
  act(() => row.props.onCommit(['B', 'A', 'C'], 'B', true))
  act(() => row.props.onAccessibilityMove('B', 1))
  await act(async () => {
    resolutions[1]?.(true)
    await Promise.resolve()
  })
  expect(positions()).toEqual({ A: 0, C: 1, B: 2 })
  await act(async () => {
    resolutions[0]?.(false)
    await Promise.resolve()
  })
  expect(positions()).toEqual({ A: 0, C: 1, B: 2 })
  unmount()
})

it.each([
  ['grouped', true],
  ['plain', true],
  ['settings', false]
] as const)(
  'locks touch scrolling only during whole-row drags for %s rows',
  (presentation, locks) => {
    const { list, row, unmount } = renderReorder(() => true, { rowPresentation: presentation })
    const shared: DragSharedState = row.props.shared
    const canScroll = () => list.dispatchEvent(new Event('touchmove', { cancelable: true }))

    expect(canScroll()).toBe(true)
    shared.activeKey.value = 'A'
    expect(canScroll()).toBe(!locks)
    shared.activeKey.value = null
    expect(canScroll()).toBe(true)
    unmount()
  }
)
