import { createElement, useEffect, useRef } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import type Animated from 'react-native-reanimated'
import { useAnimatedRef, useSharedValue } from 'react-native-reanimated'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { translate } from '../../i18n/mobile-i18n'
import { DragReorderList } from './DragReorderList'
import {
  dragReorderLayout,
  dragReorderPositionsFromKeys,
  dragReorderTarget,
  moveDragReorderKey,
  type DragReorderMove
} from './drag-reorder-positions'

type MockPanGesture = {
  _enabled: boolean
  _onStart?: (event: { absoluteY: number }) => void
  _onUpdate?: (event: { translationY: number; absoluteY: number }) => void
  _onFinalize?: (event: unknown, success: boolean) => void
  enabled: (value: boolean) => MockPanGesture
  activeOffsetY: () => MockPanGesture
  activateAfterLongPress: () => MockPanGesture
  failOffsetY: () => MockPanGesture
  shouldCancelWhenOutside: () => MockPanGesture
  onStart: (fn: (event: { absoluteY: number }) => void) => MockPanGesture
  onUpdate: (fn: (event: { translationY: number; absoluteY: number }) => void) => MockPanGesture
  onFinalize: (fn: (event: unknown, success: boolean) => void) => MockPanGesture
}

type ReactionEntry = {
  prepare: () => unknown
  react: (current: unknown, previous: unknown) => void
  prev: unknown
}

const activeReactions = new Set<ReactionEntry>()
let deferredJsCalls: (() => void)[] | null = null

function flushReactions(): void {
  for (const entry of activeReactions) {
    const next = entry.prepare()
    if (JSON.stringify(next) !== JSON.stringify(entry.prev)) {
      const previous = entry.prev
      entry.prev = next
      entry.react(next, previous)
    }
  }
}

vi.mock('react-native', () => ({
  View: 'View',
  StyleSheet: { create: (styles: unknown) => styles, hairlineWidth: 1 },
  Platform: { OS: 'ios', select: (o: Record<string, unknown>) => o.ios },
  Appearance: { getColorScheme: () => 'light', addChangeListener: () => ({ remove() {} }) },
  useColorScheme: () => 'light'
}))

vi.mock('react-native-gesture-handler', () => ({
  GestureDetector: 'GestureDetector',
  Gesture: {
    Pan: () => {
      const gesture: MockPanGesture = {
        _enabled: true,
        enabled(value) {
          this._enabled = value
          return this
        },
        activeOffsetY() {
          return this
        },
        activateAfterLongPress() {
          return this
        },
        failOffsetY() {
          return this
        },
        shouldCancelWhenOutside() {
          return this
        },
        onStart(fn) {
          this._onStart = fn
          return this
        },
        onUpdate(fn) {
          this._onUpdate = fn
          return this
        },
        onFinalize(fn) {
          this._onFinalize = fn
          return this
        }
      }
      return gesture
    }
  }
}))

const noopFrameSetActive = () => {}

vi.mock('react-native-reanimated', () => ({
  default: { View: 'AnimatedView' },
  Easing: { out: (fn: (v: number) => number) => fn, cubic: (v: number) => v },
  interpolateColor: (value: number, _input: number[], output: string[]) =>
    value > 0 ? output[1] : output[0],
  measure: () => null,
  scrollTo: () => {},
  runOnJS:
    <Args extends unknown[]>(fn: (...args: Args) => unknown) =>
    (...args: Args): void => {
      if (deferredJsCalls) {
        deferredJsCalls.push(() => {
          fn(...args)
        })
        return
      }
      fn(...args)
    },
  runOnUI:
    <Args extends unknown[], Result>(fn: (...args: Args) => Result) =>
    (...args: Args) => {
      const result = fn(...args)
      flushReactions()
      return result
    },
  useAnimatedRef: () => ({ current: null }),
  useSharedValue: <T,>(initial: T) => {
    const ref = useRef<{ value: T } | null>(null)
    if (!ref.current) {
      ref.current = { value: initial }
    }
    return ref.current
  },
  useDerivedValue: <T,>(updater: () => T) => ({
    get value() {
      return updater()
    }
  }),
  useAnimatedStyle: (updater: () => Record<string, unknown>) => updater(),
  useAnimatedReaction: (
    prepare: () => unknown,
    react: (current: unknown, previous: unknown) => void,
    deps: unknown[]
  ) => {
    // Like Reanimated, a rebuilt reaction still gets the value it last saw.
    const last = useRef<unknown>(null)
    useEffect(() => {
      const initial = prepare()
      const entry: ReactionEntry = { prepare, react, prev: initial }
      activeReactions.add(entry)
      react(initial, last.current)
      return () => {
        last.current = entry.prev
        activeReactions.delete(entry)
      }
    }, deps)
  },
  useFrameCallback: () => ({ setActive: noopFrameSetActive }),
  withSpring: <T,>(value: T) => value,
  withTiming: <T,>(value: T) => value
}))

vi.mock('lucide-react-native', () => ({ GripVertical: 'GripVertical' }))
vi.mock('../motion/ArrivalFade', () => ({ ArrivalFade: 'ArrivalFade' }))
vi.mock('../../i18n/use-mobile-translation', () => ({ useMobileTranslation: () => translate }))
vi.mock('../../platform/haptics/haptics', () => ({
  triggerEdgeBump: () => {},
  triggerMediumImpact: () => {},
  triggerSelection: () => {}
}))
vi.mock('../../platform/accessibility/use-reduced-motion', () => ({ useReduceMotion: () => false }))
vi.mock('./drag-reorder-scroll-lock', () => ({ attachDragReorderTouchScrollLock: () => undefined }))

type TestItem = { id: string; fixed?: boolean; sending?: boolean }

function applyHostMove(ids: string[], move: DragReorderMove): string[] {
  const remaining = ids.filter((id) => id !== move.movedId)
  const anchor = 'beforeId' in move ? move.beforeId : move.afterId
  const at = remaining.indexOf(anchor)
  expect(at).toBeGreaterThanOrEqual(0)
  remaining.splice(at + ('afterId' in move ? 1 : 0), 0, move.movedId)
  return remaining
}

const ROW_HEIGHT = 50

let renderer: ReactTestRenderer | null = null

afterEach(() => {
  deferredJsCalls = null
  if (renderer) {
    act(() => renderer!.unmount())
    renderer = null
  }
  activeReactions.clear()
})

function TestListHarness(args: {
  items: TestItem[]
  rowHeight?: number | null
  scopeKey?: string
  onMove?: (move: DragReorderMove) => boolean | void
  onReorder?: (keys: string[]) => void
}) {
  const scrollRef = useAnimatedRef<Animated.ScrollView>()
  const scrollOffsetY = useSharedValue(0)
  const scrollContentHeight = useSharedValue(400)
  return createElement(DragReorderList<TestItem>, {
    items: args.items,
    itemKey: (item) => item.id,
    canMove: (item) => !item.sending,
    canDrag: (item) => !item.fixed,
    ...(args.rowHeight === null ? {} : { rowHeight: args.rowHeight ?? ROW_HEIGHT }),
    scopeKey: args.scopeKey,
    rowPresentation: 'plain',
    liftFromRow: true,
    renderRow: (item, handle) =>
      createElement('View', { testID: `row-${item.id}`, key: item.id }, handle),
    onMove: args.onMove,
    onReorder: args.onReorder,
    scrollRef,
    scrollOffsetY,
    scrollContentHeight
  })
}

function renderList(args: {
  items: TestItem[]
  rowHeight?: number | null
  scopeKey?: string
  onMove?: (move: DragReorderMove) => boolean | void
  onReorder?: (keys: string[]) => void
}): ReactTestRenderer {
  const element = createElement(TestListHarness, args)
  if (!renderer) {
    act(() => {
      renderer = create(element)
    })
  } else {
    act(() => {
      renderer!.update(element)
    })
  }
  return renderer!
}

function isMockPanGesture(value: unknown): value is MockPanGesture {
  return typeof value === 'object' && value !== null && 'onStart' in value && 'onFinalize' in value
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function getRowHandle(tree: ReactTestRenderer, id: string) {
  const row = tree.root.findByProps({ testID: `row-${id}` })
  return row.findAll((node) => Array.isArray(node.props.accessibilityActions))[0] ?? null
}

function getRowGesture(tree: ReactTestRenderer, id: string): MockPanGesture | null {
  const detectors = tree.root.findAll((node) => String(node.type) === 'GestureDetector')
  for (const detector of detectors) {
    if (detector.findAllByProps({ testID: `row-${id}` }).length > 0) {
      const gesture: unknown = detector.props.gesture
      return isMockPanGesture(gesture) ? gesture : null
    }
  }
  return null
}

describe('DragReorderList mixed movable and non-movable items', () => {
  it('places A right after B and before Automation in [A, B, Automation, C] on drag and a11y move', () => {
    const items: TestItem[] = [
      { id: 'A' },
      { id: 'B' },
      { id: 'Automation', fixed: true },
      { id: 'C' }
    ]
    const moves: DragReorderMove[] = []
    const orders: string[][] = []
    const tree = renderList({
      items,
      onMove: (move) => {
        moves.push(move)
      },
      onReorder: (order) => {
        orders.push(order)
      }
    })

    // Non-movable row has no grip handle, no move actions, and no GestureDetector.
    expect(getRowHandle(tree, 'Automation')).toBeNull()
    expect(getRowGesture(tree, 'Automation')).toBeNull()

    // Accessibility moveDown on A moves it one slot to index 1 (before Automation, never after it).
    const handleA = getRowHandle(tree, 'A')!
    act(() => {
      handleA.props.onAccessibilityAction({ nativeEvent: { actionName: 'moveDown' } })
    })
    expect(moves).toEqual([{ movedId: 'A', beforeId: 'Automation' }])
    expect(orders).toEqual([['B', 'A', 'Automation', 'C']])
    expect(applyHostMove(['A', 'B', 'Automation', 'C'], moves[0]!)).toEqual([
      'B',
      'A',
      'Automation',
      'C'
    ])

    // Dragging A down 1 row (50px) lands at index 1; dragging down 2 rows (100px) crosses Automation.
    moves.length = 0
    orders.length = 0
    renderList({ items, scopeKey: 'drag-1', onMove: (move) => void moves.push(move) })
    const gestureA = getRowGesture(tree, 'A')!
    act(() => {
      gestureA._onStart?.({ absoluteY: 25 })
      gestureA._onUpdate?.({ translationY: 50, absoluteY: 75 })
      flushReactions()
      gestureA._onFinalize?.({}, true)
      flushReactions()
    })
    expect(moves).toEqual([{ movedId: 'A', beforeId: 'Automation' }])
    expect(applyHostMove(['A', 'B', 'Automation', 'C'], moves[0]!)).toEqual([
      'B',
      'A',
      'Automation',
      'C'
    ])

    // Now drag A past Automation to index 2 ([B, Automation, A, C]) and to tail ([B, Automation, C, A]).
    moves.length = 0
    renderList({ items, scopeKey: 'drag-2', onMove: (move) => void moves.push(move) })
    act(() => {
      const g = getRowGesture(tree, 'A')!
      g._onStart?.({ absoluteY: 25 })
      g._onUpdate?.({ translationY: 100, absoluteY: 125 })
      flushReactions()
      g._onFinalize?.({}, true)
      flushReactions()
    })
    expect(moves).toEqual([{ movedId: 'A', beforeId: 'C' }])
    expect(applyHostMove(['A', 'B', 'Automation', 'C'], moves[0]!)).toEqual([
      'B',
      'Automation',
      'A',
      'C'
    ])

    moves.length = 0
    renderList({ items, scopeKey: 'drag-3', onMove: (move) => void moves.push(move) })
    act(() => {
      const g = getRowGesture(tree, 'A')!
      g._onStart?.({ absoluteY: 25 })
      g._onUpdate?.({ translationY: 150, absoluteY: 175 })
      flushReactions()
      g._onFinalize?.({}, true)
      flushReactions()
    })
    expect(moves).toEqual([{ movedId: 'A', afterId: 'C' }])
    expect(applyHostMove(['A', 'B', 'Automation', 'C'], moves[0]!)).toEqual([
      'B',
      'Automation',
      'C',
      'A'
    ])
  })

  it('steps across multiple held cards in both directions, respects head/tail bounds, and swaps [A, X] <-> [X, A]', () => {
    let stepCount = 0
    const runStep = (order: TestItem[], id: string, action: 'moveUp' | 'moveDown') => {
      const moves: DragReorderMove[] = []
      const orders: string[][] = []
      const tree = renderList({
        items: order,
        scopeKey: `step-${++stepCount}`,
        onMove: (move) => void moves.push(move),
        onReorder: (next) => void orders.push(next)
      })
      act(() => {
        getRowHandle(tree, id)!.props.onAccessibilityAction({ nativeEvent: { actionName: action } })
      })
      return { move: moves[0] ?? null, order: orders[0] ?? null }
    }

    const fixed = (id: string): TestItem => ({ id, fixed: true })
    const movable = (id: string): TestItem => ({ id })

    // Forward across two held cards: [A, X, Y, B] -> [X, A, Y, B] -> [X, Y, A, B] -> [X, Y, B, A]
    const s1 = runStep([movable('A'), fixed('X'), fixed('Y'), movable('B')], 'A', 'moveDown')
    expect(s1).toEqual({
      move: { movedId: 'A', beforeId: 'Y' },
      order: ['X', 'A', 'Y', 'B']
    })
    expect(applyHostMove(['A', 'X', 'Y', 'B'], s1.move!)).toEqual(['X', 'A', 'Y', 'B'])

    const s2 = runStep([fixed('X'), movable('A'), fixed('Y'), movable('B')], 'A', 'moveDown')
    expect(s2).toEqual({
      move: { movedId: 'A', beforeId: 'B' },
      order: ['X', 'Y', 'A', 'B']
    })
    expect(applyHostMove(['X', 'A', 'Y', 'B'], s2.move!)).toEqual(['X', 'Y', 'A', 'B'])

    const s3 = runStep([fixed('X'), fixed('Y'), movable('A'), movable('B')], 'A', 'moveDown')
    expect(s3).toEqual({
      move: { movedId: 'A', afterId: 'B' },
      order: ['X', 'Y', 'B', 'A']
    })
    expect(applyHostMove(['X', 'Y', 'A', 'B'], s3.move!)).toEqual(['X', 'Y', 'B', 'A'])

    // Reverse back across both held cards
    const r1 = runStep([fixed('X'), fixed('Y'), movable('A'), movable('B')], 'A', 'moveUp')
    expect(r1).toEqual({
      move: { movedId: 'A', beforeId: 'Y' },
      order: ['X', 'A', 'Y', 'B']
    })
    const r2 = runStep([fixed('X'), movable('A'), fixed('Y'), movable('B')], 'A', 'moveUp')
    expect(r2).toEqual({
      move: { movedId: 'A', beforeId: 'X' },
      order: ['A', 'X', 'Y', 'B']
    })

    // Head and tail bounds are no-ops
    expect(runStep([movable('A'), fixed('X'), movable('B')], 'A', 'moveUp')).toEqual({
      move: null,
      order: null
    })
    expect(runStep([movable('A'), fixed('X'), movable('B')], 'B', 'moveDown')).toEqual({
      move: null,
      order: null
    })

    // Single movable card crossing single held card: [A, X] <-> [X, A]
    const pairDown = runStep([movable('A'), fixed('X')], 'A', 'moveDown')
    expect(pairDown).toEqual({ move: { movedId: 'A', afterId: 'X' }, order: ['X', 'A'] })
    expect(applyHostMove(['A', 'X'], pairDown.move!)).toEqual(['X', 'A'])

    const pairUp = runStep([fixed('X'), movable('A')], 'A', 'moveUp')
    expect(pairUp).toEqual({ move: { movedId: 'A', beforeId: 'X' }, order: ['A', 'X'] })
    expect(applyHostMove(['X', 'A'], pairUp.move!)).toEqual(['A', 'X'])
  })

  it('moves past a held card but never past or beside one the host does not hold yet', () => {
    const moves: DragReorderMove[] = []
    const orders: string[][] = []
    const tree = renderList({
      items: [{ id: 'A' }, { id: 'X', fixed: true }, { id: 'S', sending: true }],
      onMove: (move) => void moves.push(move),
      onReorder: (order) => void orders.push(order)
    })
    expect(getRowHandle(tree, 'S')).toBeNull()
    const gesture = getRowGesture(tree, 'A')!
    act(() => {
      gesture._onStart?.({ absoluteY: 25 })
      gesture._onUpdate?.({ translationY: 100, absoluteY: 125 })
      flushReactions()
      gesture._onFinalize?.({}, true)
      flushReactions()
    })
    expect(moves).toEqual([{ movedId: 'A', afterId: 'X' }])
    expect(orders).toEqual([['X', 'A', 'S']])
  })

  it('rejects non-movable source admission, synchronous onMove refusal, and unchanged drops', () => {
    const onMove = vi.fn(() => true)
    const onReorder = vi.fn()
    const tree = renderList({
      items: [{ id: 'A' }, { id: 'X', fixed: true }],
      onMove,
      onReorder
    })

    // Start dragging A, then A becomes non-movable before finalize -> rejected cleanly.
    const gestureA = getRowGesture(tree, 'A')!
    act(() => {
      gestureA._onStart?.({ absoluteY: 25 })
      gestureA._onUpdate?.({ translationY: 50, absoluteY: 75 })
      flushReactions()
    })
    renderList({
      items: [
        { id: 'A', fixed: true },
        { id: 'X', fixed: true }
      ],
      onMove,
      onReorder
    })
    act(() => {
      gestureA._onFinalize?.({}, true)
      flushReactions()
    })
    expect(onMove).not.toHaveBeenCalled()
    expect(onReorder).not.toHaveBeenCalled()

    // Synchronous refusal from onMove invokes no onReorder.
    const refuseMove = vi.fn(() => false)
    renderList({
      items: [{ id: 'A' }, { id: 'X', fixed: true }],
      onMove: refuseMove,
      onReorder
    })
    act(() => {
      getRowHandle(tree, 'A')!.props.onAccessibilityAction({
        nativeEvent: { actionName: 'moveDown' }
      })
    })
    expect(refuseMove).toHaveBeenCalledWith({ movedId: 'A', afterId: 'X' })
    expect(onReorder).not.toHaveBeenCalled()

    // Unchanged drop calls neither callback.
    onMove.mockClear()
    renderList({
      items: [{ id: 'A' }, { id: 'X', fixed: true }],
      onMove,
      onReorder
    })
    act(() => {
      const g = getRowGesture(tree, 'A')!
      g._onStart?.({ absoluteY: 25 })
      g._onUpdate?.({ translationY: 0, absoluteY: 25 })
      flushReactions()
      g._onFinalize?.({}, true)
      flushReactions()
    })
    expect(onMove).not.toHaveBeenCalled()
    expect(onReorder).not.toHaveBeenCalled()
  })

  it('rejects a queued drop commit from a previous catalog after catalog changes', () => {
    const onMove = vi.fn(() => true)
    const onReorder = vi.fn()
    const items: TestItem[] = [{ id: 'A' }, { id: 'B' }]
    const tree = renderList({ items, scopeKey: 'session-1', onMove, onReorder })

    const gestureA = getRowGesture(tree, 'A')!
    act(() => {
      gestureA._onStart?.({ absoluteY: 25 })
      gestureA._onUpdate?.({ translationY: 50, absoluteY: 75 })
      flushReactions()
    })

    // Queue runOnJS from finalize under session-1, then switch catalog before JS drains it.
    const queued: (() => void)[] = []
    deferredJsCalls = queued
    try {
      act(() => {
        gestureA._onFinalize?.({}, true)
        flushReactions()
      })
      deferredJsCalls = null
      expect(queued.length).toBeGreaterThan(0)

      renderList({ items, scopeKey: 'session-2', onMove, onReorder })

      act(() => {
        for (const call of queued) {
          call()
        }
        flushReactions()
      })
    } finally {
      deferredJsCalls = null
    }

    expect(onMove).not.toHaveBeenCalled()
    expect(onReorder).not.toHaveBeenCalled()
  })

  it('clears raised zIndex when catalog cleanup cancels an active drag before finalize', () => {
    const tree = renderList({
      items: [{ id: 'A' }, { id: 'X', fixed: true }, { id: 'B' }]
    })

    const getRowZIndex = (id: string) => {
      const animatedViews = tree.root.findAll((node) => String(node.type) === 'AnimatedView')
      const wrapper = animatedViews.find(
        (view) =>
          Array.isArray(view.props.style) && view.findAllByProps({ testID: `row-${id}` }).length > 0
      )
      const styles: unknown = wrapper?.props.style
      const last = Array.isArray(styles) ? styles.at(-1) : undefined
      return isRecord(last) ? last.zIndex : undefined
    }

    expect(getRowZIndex('A')).toBe(0)
    const gestureA = getRowGesture(tree, 'A')!
    act(() => {
      gestureA._onStart?.({ absoluteY: 25 })
      flushReactions()
    })
    renderList({ items: [{ id: 'A' }, { id: 'X', fixed: true }, { id: 'B' }] })
    expect(getRowZIndex('A')).toBe(2)

    // Catalog changes (B disappears) while drag is active; activeKey clears before finalize.
    renderList({ items: [{ id: 'A' }, { id: 'X', fixed: true }] })
    act(() => {
      flushReactions()
    })
    renderList({ items: [{ id: 'A' }, { id: 'X', fixed: true }] })
    expect(getRowZIndex('A')).toBe(0)
  })

  it('positions variable-height rows at exact cumulative offsets mid-drag and lifts plain rows on an opaque surface', () => {
    const items: TestItem[] = [{ id: 'typed-1' }, { id: 'held', fixed: true }, { id: 'typed-2' }]
    const heights: Record<string, number> = { 'typed-1': 48, held: 76, 'typed-2': 48 }

    // Pure geometry check: every row's top equals the sum of heights above it across variable-height moves.
    const initialPositions = dragReorderPositionsFromKeys(['typed-1', 'held', 'typed-2'])
    const initialLayout = dragReorderLayout(initialPositions, heights)
    expect(initialLayout.tops).toEqual({ 'typed-1': 0, held: 48, 'typed-2': 124 })

    // Crossing held's midpoint (48 + 76/2 = 86) requires top + 48 > 86 => top > 38.
    expect(dragReorderTarget(initialPositions, heights, initialLayout, 'typed-1', 38)).toBe(0)
    expect(dragReorderTarget(initialPositions, heights, initialLayout, 'typed-1', 39)).toBe(1)
    const afterHeld = moveDragReorderKey(initialPositions, 'typed-1', 1)
    const afterHeldLayout = dragReorderLayout(afterHeld, heights)
    expect(afterHeldLayout.tops).toEqual({ held: 0, 'typed-1': 76, 'typed-2': 124 })
    // Crossing back up requires top < 38 (symmetric, no oscillation at 39).
    expect(dragReorderTarget(afterHeld, heights, afterHeldLayout, 'typed-1', 39)).toBe(1)
    expect(dragReorderTarget(afterHeld, heights, afterHeldLayout, 'typed-1', 37)).toBe(0)

    // Mounted DragReorderList with measured variable heights (no fixed rowHeight).
    const rafQueue: FrameRequestCallback[] = []
    const origRaf = globalThis.requestAnimationFrame
    const origCancelRaf = globalThis.cancelAnimationFrame
    globalThis.requestAnimationFrame = (cb) => {
      rafQueue.push(cb)
      return rafQueue.length
    }
    globalThis.cancelAnimationFrame = () => {}

    try {
      const moves: DragReorderMove[] = []
      const tree = renderList({
        items,
        rowHeight: null,
        onMove: (move) => void moves.push(move)
      })

      const getRowWrapper = (id: string) => {
        const animatedViews = tree.root.findAll((node) => String(node.type) === 'AnimatedView')
        return animatedViews.find(
          (view) =>
            Array.isArray(view.props.style) &&
            view.findAllByProps({ testID: `row-${id}` }).length > 0
        )
      }

      const getRowAnimatedStyle = (id: string) => {
        const wrapper = getRowWrapper(id)
        const styles: unknown = wrapper?.props.style
        const last = Array.isArray(styles) ? styles.at(-1) : undefined
        return isRecord(last) ? last : {}
      }

      const getTranslateY = (id: string) => {
        const transform = getRowAnimatedStyle(id).transform
        if (!Array.isArray(transform)) {
          return undefined
        }
        const entry = transform.find((item) => isRecord(item) && 'translateY' in item)
        return isRecord(entry) ? entry.translateY : undefined
      }

      // Measure each row with its distinct height (48, 76, 48).
      act(() => {
        for (const item of items) {
          getRowWrapper(item.id)?.props.onLayout({
            nativeEvent: { layout: { height: heights[item.id] } }
          })
        }
        while (rafQueue.length > 0) {
          rafQueue.shift()!(0)
        }
        flushReactions()
      })
      renderList({ items, rowHeight: null, onMove: (move) => void moves.push(move) })

      expect(getTranslateY('typed-1')).toBe(0)
      expect(getTranslateY('held')).toBe(48)
      expect(getTranslateY('typed-2')).toBe(124)
      expect(getRowAnimatedStyle('typed-1').backgroundColor).toBeUndefined()

      // Drag typed-1 past held (translationY = 50 -> crosses midpoint 86).
      const gesture = getRowGesture(tree, 'typed-1')!
      act(() => {
        gesture._onStart?.({ absoluteY: 24 })
        gesture._onUpdate?.({ translationY: 50, absoluteY: 74 })
        flushReactions()
      })
      renderList({ items, rowHeight: null, onMove: (move) => void moves.push(move) })

      // Non-active rows sit at exact cumulative heights (held: 0, typed-2: 76 + 48 = 124);
      // active typed-1 follows the pointer (50) on an opaque raised surface with shadow.
      expect(getTranslateY('held')).toBe(0)
      expect(getTranslateY('typed-1')).toBe(50)
      expect(getTranslateY('typed-2')).toBe(124)
      expect(getRowAnimatedStyle('typed-1').backgroundColor).toBe('#2e2e2e')
      expect(getRowAnimatedStyle('typed-1').shadowOpacity).toBeGreaterThan(0)

      // Drag further past typed-2 (midpoint 124 + 24 = 148 -> top + 48 > 148 => top > 100):
      // preview order becomes [held (76), typed-2 (48), typed-1 (48)] -> held: 0, typed-2: 76.
      act(() => {
        gesture._onUpdate?.({ translationY: 110, absoluteY: 134 })
        flushReactions()
      })
      renderList({ items, rowHeight: null, onMove: (move) => void moves.push(move) })
      expect(getTranslateY('held')).toBe(0)
      expect(getTranslateY('typed-2')).toBe(76)
      expect(getTranslateY('typed-1')).toBe(110)

      // Drag back between held and typed-2, then release: settles at exact cumulative tops with transparent resting bg.
      act(() => {
        gesture._onUpdate?.({ translationY: 50, absoluteY: 74 })
        flushReactions()
        gesture._onFinalize?.({}, true)
        flushReactions()
      })
      renderList({ items, rowHeight: null, onMove: (move) => void moves.push(move) })

      expect(moves).toEqual([{ movedId: 'typed-1', beforeId: 'typed-2' }])
      expect(getTranslateY('held')).toBe(0)
      expect(getTranslateY('typed-1')).toBe(76)
      expect(getTranslateY('typed-2')).toBe(124)
      expect(getRowAnimatedStyle('typed-1').backgroundColor).toBeUndefined()
      expect(getRowAnimatedStyle('typed-1').shadowOpacity).toBe(0)
    } finally {
      globalThis.requestAnimationFrame = origRaf
      globalThis.cancelAnimationFrame = origCancelRaf
    }
  })
})
