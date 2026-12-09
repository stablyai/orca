import { createElement, useContext, useRef } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { NativeScrollEvent, NativeSyntheticEvent, ScrollViewProps } from 'react-native'
import type { NativeChatMessage } from '../../../../../../src/shared/native-chat/native-chat-types'
import { MobileNativeChatGrowthHoldContext } from './mobile-native-chat-growth-hold'
import { MobileNativeChatPageList } from './MobileNativeChatPageList'
import { stepMobileNativeChatWindow, sumBottomSpacerHeight } from './mobile-native-chat-windowing'
import {
  mobileNativeChatRowBoxProps,
  mobileNativeChatRowId,
  type MobileNativeChatScrollNode
} from './mobile-native-chat-reading-place'
import { forgetMobileNativeChatPlace } from './use-mobile-native-chat-place-keeper'
import {
  useMobileNativeChatTailFollow,
  type MobileNativeChatListHandle
} from './use-mobile-native-chat-tail-follow'

vi.mock('react-native', () => ({ Platform: { OS: 'web' } }))

type Listener = (event: Event) => void
type FakeScroller = MobileNativeChatScrollNode & {
  addEventListener: (type: string, listener: Listener) => void
  removeEventListener: (type: string, listener: Listener) => void
  dispatch: (type: string, init?: Record<string, unknown>) => void
  writes: number[]
  triggerScroll: () => void
  setHeights: (next: readonly number[], keys: readonly string[]) => void
}

const VIEW = 200
let activeScroller: FakeScroller | null = null
let activeOnScroll: ScrollViewProps['onScroll']

function RowText({ text }: { text: string }) {
  return createElement('span', null, text)
}

function createScrollEvent(y: number, height: number): NativeSyntheticEvent<NativeScrollEvent> {
  const nativeEvent: NativeScrollEvent = {
    contentInset: { top: 0, left: 0, bottom: 0, right: 0 },
    contentOffset: { x: 0, y },
    contentSize: { width: 320, height },
    layoutMeasurement: { width: 320, height: VIEW },
    zoomScale: 1
  }
  return {
    nativeEvent,
    currentTarget: 1,
    target: 1,
    dispatchConfig: { registrationName: 'onScroll' },
    bubbles: false,
    cancelable: false,
    defaultPrevented: false,
    eventPhase: 0,
    isTrusted: true,
    preventDefault: () => {},
    isDefaultPrevented: () => false,
    stopPropagation: () => {},
    isPropagationStopped: () => false,
    persist: () => {},
    timeStamp: 0,
    type: 'scroll'
  }
}

vi.mock('./MobileNativeChatPageScroll', () => ({
  MobileNativeChatPageScroll: ({
    ref,
    children,
    onScroll
  }: ScrollViewProps & { ref?: React.Ref<{ getScrollableNode: () => unknown }> }) => {
    activeOnScroll = onScroll
    const handle = { getScrollableNode: () => activeScroller, getInnerViewNode: () => null }
    if (typeof ref === 'function') {
      ref(handle)
    } else if (ref && 'current' in ref) {
      ref.current = handle
    }
    return createElement('ScrollView', null, children)
  }
}))

function createFakeScroller(
  initialKeys: readonly string[],
  initialHeights: readonly number[]
): FakeScroller {
  const listeners = new Map<string, Set<Listener>>()
  const writes: number[] = []
  let rowKeys = [...initialKeys]
  let heights = [...initialHeights]
  let scrollTopValue = 0

  const startOf = (at: number) => heights.slice(0, at).reduce((sum, height) => sum + height, 0)
  const totalHeight = () => Math.max(VIEW, startOf(heights.length))
  const viewTop = () => totalHeight() - VIEW + scrollTopValue

  const makeRow = (key: string, at: number) => ({
    getBoundingClientRect: () => ({
      top: startOf(at) - viewTop(),
      bottom: startOf(at + 1) - viewTop()
    }),
    getAttribute: (name: string) => (name === 'data-testid' ? mobileNativeChatRowId(key) : null),
    querySelectorAll: () => [],
    nextElementSibling: null
  })

  const rowBoxAttr = Object.keys(mobileNativeChatRowBoxProps)[0]!

  const scroller: FakeScroller = {
    get scrollTop() {
      return scrollTopValue
    },
    set scrollTop(value: number) {
      scrollTopValue = value
      writes.push(value)
    },
    clientHeight: VIEW,
    get scrollHeight() {
      return totalHeight()
    },
    getBoundingClientRect: () => ({ top: 0, bottom: VIEW }),
    getAttribute: () => null,
    querySelectorAll: () => [],
    querySelector: (selector: string) =>
      selector === `[${rowBoxAttr}]`
        ? {
            getBoundingClientRect: () => ({ top: -viewTop(), bottom: totalHeight() - viewTop() }),
            getAttribute: () => null,
            querySelectorAll: () => [],
            nextElementSibling: null,
            get children() {
              return rowKeys.map((key, at) => makeRow(key, at))
            }
          }
        : null,
    addEventListener: (type, listener) => {
      const set = listeners.get(type) ?? new Set<Listener>()
      set.add(listener)
      listeners.set(type, set)
    },
    removeEventListener: (type, listener) => {
      listeners.get(type)?.delete(listener)
    },
    dispatch: (type, init = {}) => {
      const event = Object.assign(new Event(type), init)
      for (const listener of Array.from(listeners.get(type) ?? [])) {
        listener(event)
      }
    },
    writes,
    triggerScroll: () => {
      activeOnScroll?.(
        createScrollEvent(Math.max(0, totalHeight() - VIEW + scrollTopValue), totalHeight())
      )
    },
    setHeights: (next, keys) => {
      heights = [...next]
      rowKeys = [...keys]
    }
  }
  return scroller
}

function message(id: string, text = id): NativeChatMessage {
  return {
    id,
    role: 'assistant',
    blocks: [{ type: 'text', text }],
    timestamp: null,
    source: 'transcript'
  }
}

function drawnTexts(renderer: ReactTestRenderer): string[] {
  return renderer.root.findAllByType(RowText).map((node) => String(node.props.text))
}

let renderer: ReactTestRenderer | null = null
let latestHeld: (() => boolean) | null = null
let latestFollowing: (() => boolean) | null = null
const scopes = new Set<string>()

function GrowthProbe() {
  const growth = useContext(MobileNativeChatGrowthHoldContext)
  latestHeld = growth.held
  return null
}

function Harness({
  scope,
  rows,
  resolveRow
}: {
  scope: string
  rows: readonly NativeChatMessage[]
  resolveRow?: Parameters<typeof MobileNativeChatPageList>[0]['resolveRow']
}) {
  const tail = useMobileNativeChatTailFollow({ scopeKey: scope, hasItems: rows.length > 0 })
  latestFollowing = tail.pageListProps.isFollowing
  const rowKeys = useRef({
    scope,
    keyOf: (row: NativeChatMessage) => row.id,
    current: (key: string) => key,
    placement: () => 'row'
  }).current
  const listRef = useRef<MobileNativeChatListHandle | null>(null)
  return (
    <MobileNativeChatPageList
      {...tail.pageListProps}
      ref={(handle) => {
        listRef.current = handle
        tail.pageListProps.ref(handle)
      }}
      rows={rows}
      rowKeys={rowKeys}
      resolveRow={resolveRow}
      layoutKey="1:default:normal"
      contentContainerStyle={undefined}
      header={<GrowthProbe />}
      footer={null}
      emptyStateView={null}
      onScroll={() => {}}
      renderItem={({ item }) =>
        createElement(RowText, {
          text: item.blocks[0]?.type === 'text' ? item.blocks[0].text : item.id
        })
      }
    />
  )
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-12-02T12:00:00Z'))
})

afterEach(() => {
  act(() => renderer?.unmount())
  renderer = null
  activeScroller = null
  activeOnScroll = undefined
  latestHeld = null
  latestFollowing = null
  for (const scope of scopes) {
    forgetMobileNativeChatPlace(scope)
  }
  scopes.clear()
  vi.useRealTimers()
})

it('keeps the growth hold across touch pointercancel until touchend so scrollTop is not written mid-drag', () => {
  const scope = 'touch-pointercancel'
  scopes.add(scope)
  const initialRows = [message('r0'), message('r1'), message('r2'), message('r3', 'v1')]
  const scroller = createFakeScroller(['r0', 'r1', 'r2', 'r3'], [150, 150, 150, 150])
  activeScroller = scroller

  act(() => {
    renderer = create(<Harness scope={scope} rows={initialRows} />)
  })

  // Park the reader on r1 away from the tail.
  act(() => {
    scroller.scrollTop = -250
    scroller.writes.length = 0
    scroller.triggerScroll()
  })
  expect(latestFollowing?.()).toBe(false)

  // Start a touch drag, then simulate Android WebView firing pointercancel as native panning takes over.
  act(() => {
    scroller.dispatch('pointerdown', { pointerType: 'touch', pointerId: 1 })
    scroller.dispatch('touchstart', { touches: [{}] })
    scroller.dispatch('pointercancel', { pointerType: 'touch', pointerId: 1 })
  })

  // Stream a new version of r3 and wait longer than REST_MS (300ms) while the finger is still pressed.
  const grownRows = [message('r0'), message('r1'), message('r2'), message('r3', 'v2')]
  act(() => {
    renderer!.update(<Harness scope={scope} rows={grownRows} />)
    vi.advanceTimersByTime(500)
  })
  expect(latestHeld?.()).toBe(true)
  expect(drawnTexts(renderer!)).toEqual(['r0', 'r1', 'r2', 'v1'])
  expect(scroller.writes).toEqual([])

  // Lift the finger: now the list settles, flushes r3 growth, and anchors r1 by correcting scrollTop -120.
  act(() => {
    scroller.setHeights([150, 150, 150, 270], ['r0', 'r1', 'r2', 'r3'])
    scroller.dispatch('touchend', { touches: [] })
    vi.advanceTimersByTime(400)
  })
  expect(latestHeld?.()).toBe(false)
  expect(drawnTexts(renderer!)).toEqual(['r0', 'r1', 'r2', 'v2'])
  expect(scroller.scrollTop).toBe(-370)
})

it('holds streamed growth on touch-down at the tail and across dragging back to <= 1px until lift', () => {
  const scope = 'touch-tail-hold'
  scopes.add(scope)
  const initialRows = [message('r0'), message('r1'), message('r2', 'v1')]
  const scroller = createFakeScroller(['r0', 'r1', 'r2'], [150, 150, 150])
  activeScroller = scroller

  act(() => {
    renderer = create(<Harness scope={scope} rows={initialRows} />)
  })
  expect(latestFollowing?.()).toBe(true)

  // Press and hold at the tail without scrolling away.
  act(() => {
    scroller.dispatch('pointerdown', { pointerType: 'touch', pointerId: 1 })
    scroller.dispatch('touchstart', { touches: [{}] })
  })
  const secondRows = [message('r0'), message('r1'), message('r2', 'v2'), message('r3', 'chunk-2')]
  act(() => {
    renderer!.update(<Harness scope={scope} rows={secondRows} />)
    vi.advanceTimersByTime(500)
  })
  expect(latestHeld?.()).toBe(true)
  expect(drawnTexts(renderer!)).toEqual(['r0', 'r1', 'v1'])

  // Drag up and back within <= 1px of the tail while still holding the finger down.
  act(() => {
    scroller.scrollTop = -60
    scroller.triggerScroll()
    scroller.scrollTop = -0.5
    scroller.triggerScroll()
  })
  const thirdRows = [...secondRows, message('r4', 'chunk-3')]
  act(() => {
    renderer!.update(<Harness scope={scope} rows={thirdRows} />)
    vi.advanceTimersByTime(500)
  })
  expect(latestHeld?.()).toBe(true)
  expect(drawnTexts(renderer!)).toEqual(['r0', 'r1', 'v1'])

  // Lift at the tail: growth immediately flushes and tail following stays active.
  act(() => {
    scroller.dispatch('touchend', { touches: [] })
  })
  expect(latestHeld?.()).toBe(false)
  expect(latestFollowing?.()).toBe(true)
  expect(drawnTexts(renderer!)).toEqual(['r0', 'r1', 'v2', 'chunk-2', 'chunk-3'])
})

it('releases the growth hold when the page hides before the lift arrives', () => {
  const scope = 'touch-lost-lift'
  scopes.add(scope)
  const scroller = createFakeScroller(['r0', 'r1', 'r2'], [150, 150, 150])
  activeScroller = scroller
  act(() => {
    renderer = create(
      <Harness scope={scope} rows={[message('r0'), message('r1'), message('r2', 'v1')]} />
    )
  })
  act(() => {
    scroller.dispatch('pointerdown', { pointerType: 'touch', pointerId: 1 })
    scroller.dispatch('touchstart', { touches: [{}] })
    scroller.dispatch('pointercancel', { pointerType: 'touch', pointerId: 1 })
  })
  act(() => {
    renderer!.update(
      <Harness scope={scope} rows={[message('r0'), message('r1'), message('r2', 'v2')]} />
    )
    vi.advanceTimersByTime(500)
  })
  expect(drawnTexts(renderer!)).toEqual(['r0', 'r1', 'v1'])

  act(() => {
    scroller.dispatch('visibilitychange')
    vi.advanceTimersByTime(400)
  })
  expect(latestHeld?.()).toBe(false)
  expect(drawnTexts(renderer!)).toEqual(['r0', 'r1', 'v2'])
})

it('releases the growth hold on touch pointercancel when no touch contacts remain', () => {
  const scope = 'touch-pointer-only-cancel'
  scopes.add(scope)
  const scroller = createFakeScroller(['r0', 'r1', 'r2'], [150, 150, 150])
  activeScroller = scroller
  act(() => {
    renderer = create(
      <Harness scope={scope} rows={[message('r0'), message('r1'), message('r2', 'v1')]} />
    )
  })

  // Pointer-only touch interaction: pointerdown followed by pointercancel with no touchstart/touchend.
  act(() => {
    scroller.dispatch('pointerdown', { pointerType: 'touch', pointerId: 7 })
  })
  act(() => {
    renderer!.update(
      <Harness scope={scope} rows={[message('r0'), message('r1'), message('r2', 'v2')]} />
    )
    vi.advanceTimersByTime(500)
  })
  expect(latestHeld?.()).toBe(true)
  expect(drawnTexts(renderer!)).toEqual(['r0', 'r1', 'v1'])

  act(() => {
    scroller.dispatch('pointercancel', { pointerType: 'touch', pointerId: 7 })
    vi.advanceTimersByTime(400)
  })
  expect(latestHeld?.()).toBe(false)
  expect(drawnTexts(renderer!)).toEqual(['r0', 'r1', 'v2'])
})

it('enforces bidirectional windowing, deferred history fetch, trusted-height gating, and one-step spacer jumps', () => {
  const rows = Array.from({ length: 100 }, (_, i) => message(`m${i}`))
  const keys = rows.map((r) => r.id)
  const indexOf = new Map(keys.map((k, i) => [k, i]))
  const heights = new Map<string, { height: number; item: NativeChatMessage; state: number }>()
  // Opening a full tail does not eagerly fetch older history; a short tail still does.
  const fullTail = createFakeScroller(keys.slice(76), Array(24).fill(100))
  expect(
    stepMobileNativeChatWindow(
      fullTail,
      { first: 76, last: 100, opening: 76, rows, keys, indexOf, heights },
      true,
      'idle',
      true
    ).shouldFetchOlder
  ).toBe(false)
  const shortRows = [message('s0'), message('s1')]
  const shortKeys = shortRows.map((r) => r.id)
  expect(
    stepMobileNativeChatWindow(
      createFakeScroller(shortKeys, [60, 60]),
      {
        first: 0,
        last: 2,
        opening: 0,
        rows: shortRows,
        keys: shortKeys,
        indexOf: new Map([
          ['s0', 0],
          ['s1', 1]
        ]),
        heights
      },
      true,
      'idle',
      true
    ).shouldFetchOlder
  ).toBe(true)

  // Scrolling far up trims below-viewport rows, measures them, and asks for older history near top.
  const atTop = createFakeScroller(keys, Array(100).fill(100))
  atTop.scrollTop = -(100 * 100 - VIEW)
  const trimmed = stepMobileNativeChatWindow(
    atTop,
    { first: 0, last: 100, opening: 76, rows, keys, indexOf, heights },
    false,
    'up',
    true
  )
  expect(trimmed.nextLast).toBeLessThan(20)
  expect(trimmed.shouldFetchOlder).toBe(true)
  expect(sumBottomSpacerHeight(keys, rows, trimmed.nextLast, heights)).toBeGreaterThan(5000)

  // Mutated/unmeasured rows defer mid-scroll on WebKit (!canCorrectMidScroll), mount within 1 screen on Chromium, and land 700-row spacer jumps in one step.
  const subHeights = new Map([
    ['m0', { height: 120, item: rows[0]!, state: 0 }],
    ['m24', { height: 120, item: message('m24-old'), state: 0 }]
  ])
  expect(sumBottomSpacerHeight(keys, rows, 24, subHeights)).toBe(76 * 120)
  const nearSpacer = createFakeScroller(keys.slice(0, 24), Array(24).fill(100))
  nearSpacer.scrollTop = -(VIEW * 0.25)
  const subCur = { first: 0, last: 24, opening: 76, rows, keys, indexOf, heights: subHeights }
  expect(stepMobileNativeChatWindow(nearSpacer, subCur, false, 'down', false, false).nextLast).toBe(
    24
  )
  expect(stepMobileNativeChatWindow(nearSpacer, subCur, false, 'down', false, true).nextLast).toBe(
    36
  )
  expect(stepMobileNativeChatWindow(nearSpacer, subCur, false, 'down', true, false).nextLast).toBe(
    36
  )

  // Fold transitions in both directions invalidate cached heights for spacer calculation and mid-scroll trust.
  const foldHeights = new Map([
    ['m0', { height: 120, item: rows[0]!, state: 0 }],
    ['m24', { height: 0, item: rows[24]!, state: 1 }],
    ['m25', { height: 240, item: rows[25]!, state: 0 }]
  ])
  // m24 expanded (was folded 0px -> fallback avg(120, 240)=180px), m25 collapsed (was 240px -> 0px), m26 folded with receipt (stays nonzero 180px).
  const resolveRow = (index: number) => ({
    foldedAway: index === 25 || index === 26,
    hasReceipt: index === 26,
    joinsWorkRun: false,
    turnStatus: null,
    reasoningExpanded: false,
    userMessageOpen: false
  })
  expect(
    sumBottomSpacerHeight(keys.slice(0, 27), rows.slice(0, 27), 24, foldHeights, resolveRow)
  ).toBe(360)
  expect(
    stepMobileNativeChatWindow(
      nearSpacer,
      { ...subCur, heights: foldHeights, resolveRow },
      false,
      'down',
      false,
      false
    ).nextLast
  ).toBe(24)
  // Reverse: m25 collapsed right at `end` (measured expanded at 240px) is also untrusted mid-scroll.
  expect(
    stepMobileNativeChatWindow(
      nearSpacer,
      { ...subCur, last: 25, heights: foldHeights, resolveRow },
      false,
      'down',
      false,
      false
    ).nextLast
  ).toBe(25)
  const hugeRows = Array.from({ length: 724 }, (_, i) => message(`h${i}`))
  const hugeKeys = hugeRows.map((r) => r.id)
  const hugeIndex = new Map(hugeKeys.map((k, i) => [k, i]))
  const hugeScroller = createFakeScroller(hugeKeys.slice(0, 24), Array(24).fill(100))
  const origQuery = hugeScroller.querySelector
  hugeScroller.querySelector = (sel: string) => {
    const box = origQuery(sel)
    return box ? { ...box, getBoundingClientRect: () => ({ top: -70_000, bottom: -67_600 }) } : null
  }
  hugeScroller.scrollTop = 0
  expect(
    stepMobileNativeChatWindow(
      hugeScroller,
      {
        first: 0,
        last: 24,
        opening: 700,
        rows: hugeRows,
        keys: hugeKeys,
        indexOf: hugeIndex,
        heights: new Map()
      },
      false,
      'down',
      true
    )
  ).toMatchObject({ nextFirst: 700, nextLast: 724 })
})

it('yields across frames instead of hitting React nested-update depth over 700 contiguous folded rows', () => {
  const scope = 'long-folded-run'
  scopes.add(scope)
  const rows = Array.from({ length: 700 }, (_, i) => message(`f${i}`))
  const scroller = createFakeScroller(
    rows.map((r) => r.id),
    rows.map((_, i) => (i < 680 ? 0 : 20))
  )
  activeScroller = scroller
  const resolveRow = (index: number) => ({
    foldedAway: index < 680,
    turnStatus: null,
    reasoningExpanded: false,
    userMessageOpen: false
  })
  // Stepping 676->0 across zero-height folded rows takes >50 12-row batches; yielding to rAF avoids Maximum update depth exceeded.
  act(() => {
    renderer = create(<Harness scope={scope} rows={rows} resolveRow={resolveRow} />)
  })
  expect(drawnTexts(renderer!).length).toBeLessThan(200)
  for (let frame = 0; frame < 8; frame += 1) {
    act(() => {
      vi.advanceTimersByTime(20)
    })
  }
  expect(drawnTexts(renderer!)[0]).toBe('f0')
})
