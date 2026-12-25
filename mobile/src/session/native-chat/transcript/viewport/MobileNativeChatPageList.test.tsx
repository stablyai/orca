import { createElement, useContext } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { ScrollViewProps } from 'react-native'
import type { NativeChatMessage } from '../../../../../../src/shared/native-chat/native-chat-types'
import { MobileNativeChatGrowthHoldContext } from './mobile-native-chat-growth-hold'
import { createRowHeightsState } from './mobile-native-chat-row-heights'
import { stepMobileNativeChatWindow, sumBottomSpacerHeight } from './mobile-native-chat-windowing'
import { forgetMobileNativeChatPlace } from './use-mobile-native-chat-place-keeper'
import {
  createFakePageListScroller,
  makeChatTestMessage,
  PageListTestHarness,
  PageListTestRow,
  type FakePageListScroller
} from './mobile-native-chat-page-list-test-fake'

import type { MobileNativeChatTailFollow } from './use-mobile-native-chat-tail-follow'

vi.mock('react-native', () => ({
  Platform: { OS: 'web' },
  Easing: { bezier: () => (t: number) => t }
}))

const VIEW = 200
let activeScroller: FakePageListScroller | null = null
let activeOnScroll: ScrollViewProps['onScroll']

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

const createFakeScroller = (initialKeys: readonly string[], initialHeights: readonly number[]) =>
  createFakePageListScroller({
    viewHeight: VIEW,
    initialKeys,
    initialHeights,
    getOnScroll: () => activeOnScroll
  })

function drawnTexts(renderer: ReactTestRenderer): string[] {
  return renderer.root.findAllByType(PageListTestRow).map((node) => String(node.props.text))
}

let renderer: ReactTestRenderer | null = null
let latestHeld: (() => boolean) | null = null
let latestFollowing: (() => boolean) | null = null
let latestTail: MobileNativeChatTailFollow | null = null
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
  resolveRow?: Parameters<typeof PageListTestHarness>[0]['resolveRow']
}) {
  return (
    <PageListTestHarness
      scope={scope}
      rows={rows}
      resolveRow={resolveRow}
      header={<GrowthProbe />}
      onFollowing={(isFollowing) => {
        latestFollowing = isFollowing
      }}
      onTail={(tail) => {
        latestTail = tail
      }}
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
  latestTail = null
  for (const scope of scopes) {
    forgetMobileNativeChatPlace(scope)
  }
  scopes.clear()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

it('keeps the growth hold across touch pointercancel until touchend so scrollTop is not written mid-drag', () => {
  const scope = 'touch-pointercancel'
  scopes.add(scope)
  const initialRows = [
    makeChatTestMessage('r0'),
    makeChatTestMessage('r1'),
    makeChatTestMessage('r2'),
    makeChatTestMessage('r3', 'v1')
  ]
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
  const grownRows = [
    makeChatTestMessage('r0'),
    makeChatTestMessage('r1'),
    makeChatTestMessage('r2'),
    makeChatTestMessage('r3', 'v2')
  ]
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
  const initialRows = [
    makeChatTestMessage('r0'),
    makeChatTestMessage('r1'),
    makeChatTestMessage('r2', 'v1')
  ]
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
  const secondRows = [
    makeChatTestMessage('r0'),
    makeChatTestMessage('r1'),
    makeChatTestMessage('r2', 'v2'),
    makeChatTestMessage('r3', 'chunk-2')
  ]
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
  const thirdRows = [...secondRows, makeChatTestMessage('r4', 'chunk-3')]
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
      <Harness
        scope={scope}
        rows={[
          makeChatTestMessage('r0'),
          makeChatTestMessage('r1'),
          makeChatTestMessage('r2', 'v1')
        ]}
      />
    )
  })
  act(() => {
    scroller.dispatch('pointerdown', { pointerType: 'touch', pointerId: 1 })
    scroller.dispatch('touchstart', { touches: [{}] })
    scroller.dispatch('pointercancel', { pointerType: 'touch', pointerId: 1 })
  })
  act(() => {
    renderer!.update(
      <Harness
        scope={scope}
        rows={[
          makeChatTestMessage('r0'),
          makeChatTestMessage('r1'),
          makeChatTestMessage('r2', 'v2')
        ]}
      />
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
      <Harness
        scope={scope}
        rows={[
          makeChatTestMessage('r0'),
          makeChatTestMessage('r1'),
          makeChatTestMessage('r2', 'v1')
        ]}
      />
    )
  })

  // Pointer-only touch interaction: pointerdown followed by pointercancel with no touchstart/touchend.
  act(() => {
    scroller.dispatch('pointerdown', { pointerType: 'touch', pointerId: 7 })
  })
  act(() => {
    renderer!.update(
      <Harness
        scope={scope}
        rows={[
          makeChatTestMessage('r0'),
          makeChatTestMessage('r1'),
          makeChatTestMessage('r2', 'v2')
        ]}
      />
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
  const rows = Array.from({ length: 100 }, (_, i) => makeChatTestMessage(`m${i}`))
  const keys = rows.map((r) => r.id)
  const indexOf = new Map(keys.map((k, i) => [k, i]))
  const rowHeights = createRowHeightsState('windowing', '1:default:normal')
  // Opening a full tail does not eagerly fetch older history; a short tail still does.
  const fullTail = createFakeScroller(keys.slice(76), Array(24).fill(100))
  expect(
    stepMobileNativeChatWindow(
      fullTail,
      { first: 76, last: 100, opening: 76, rows, keys, indexOf, rowHeights },
      true,
      'idle',
      true
    ).shouldFetchOlder
  ).toBe(false)
  const shortRows = [makeChatTestMessage('s0'), makeChatTestMessage('s1')]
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
        rowHeights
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
    { first: 0, last: 100, opening: 76, rows, keys, indexOf, rowHeights },
    false,
    'up',
    true
  )
  expect(trimmed.nextLast).toBeLessThan(20)
  expect(trimmed.shouldFetchOlder).toBe(true)
  expect(sumBottomSpacerHeight(keys, rows, trimmed.nextLast, rowHeights)).toBeGreaterThan(5000)

  // Mutated/unmeasured rows mount mid-scroll within 1 screen, before their spacer shows, and 700-row spacer jumps land in one step.
  const subHeights = createRowHeightsState(
    '',
    '',
    new Map([
      ['m0', { height: 120, item: rows[0]!, state: 0 }],
      ['m24', { height: 120, item: makeChatTestMessage('m24-old'), state: 0 }]
    ])
  )
  expect(sumBottomSpacerHeight(keys, rows, 24, subHeights)).toBe(76 * 120)
  const nearSpacer = createFakeScroller(keys.slice(0, 24), Array(24).fill(100))
  nearSpacer.scrollTop = -(VIEW * 0.25)
  const subCur = { first: 0, last: 24, opening: 76, rows, keys, indexOf, rowHeights: subHeights }
  const beforeSpacer = createFakeScroller(keys.slice(0, 24), Array(24).fill(100))
  beforeSpacer.scrollTop = -(VIEW * 1.25)
  expect(stepMobileNativeChatWindow(beforeSpacer, subCur, false, 'down', false).nextLast).toBe(24)
  expect(stepMobileNativeChatWindow(nearSpacer, subCur, false, 'down', false).nextLast).toBe(36)
  expect(stepMobileNativeChatWindow(beforeSpacer, subCur, false, 'down', true).nextLast).toBe(36)

  // Fold transitions in both directions invalidate cached heights for spacer calculation and mid-scroll trust.
  const foldHeights = createRowHeightsState(
    '',
    '',
    new Map([
      ['m0', { height: 120, item: rows[0]!, state: 0 }],
      ['m24', { height: 0, item: rows[24]!, state: 1 }],
      ['m25', { height: 240, item: rows[25]!, state: 0 }]
    ])
  )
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
      beforeSpacer,
      { ...subCur, rowHeights: foldHeights, resolveRow },
      false,
      'down',
      false
    ).nextLast
  ).toBe(24)
  // Reverse: m25 collapsed right at `end` (measured expanded at 240px) is also untrusted mid-scroll.
  expect(
    stepMobileNativeChatWindow(
      beforeSpacer,
      { ...subCur, last: 25, rowHeights: foldHeights, resolveRow },
      false,
      'down',
      false
    ).nextLast
  ).toBe(25)
  const hugeRows = Array.from({ length: 724 }, (_, i) => makeChatTestMessage(`h${i}`))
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
        rowHeights: createRowHeightsState('huge', '1:default:normal')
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
  const rows = Array.from({ length: 700 }, (_, i) => makeChatTestMessage(`f${i}`))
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

it('restores the jump button and stops following when a tap interrupts jump-to-latest mid-glide', () => {
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) =>
    Number(setTimeout(() => cb(performance.now()), 16))
  )
  vi.stubGlobal('cancelAnimationFrame', (id: number) => clearTimeout(id))
  const scope = 'jump-glide-tap-interrupt'
  scopes.add(scope)
  const initialRows = [
    makeChatTestMessage('r0'),
    makeChatTestMessage('r1'),
    makeChatTestMessage('r2'),
    makeChatTestMessage('r3', 'v1')
  ]
  const scroller = createFakeScroller(['r0', 'r1', 'r2', 'r3'], [150, 150, 150, 150])
  activeScroller = scroller

  act(() => {
    renderer = create(<Harness scope={scope} rows={initialRows} />)
  })

  // Scroll away from the tail so the jump button is shown.
  act(() => {
    scroller.scrollTop = -250
    scroller.triggerScroll()
  })
  expect(latestTail?.pageListProps.isFollowing()).toBe(false)
  expect(latestTail?.showJumpToTail).toBe(true)

  // Start the eased jump-to-latest glide; advance partway so the scroller is still well above AT_TAIL_SLOP (80px).
  act(() => {
    latestTail?.jumpToTail()
    vi.advanceTimersByTime(64)
  })
  expect(latestTail?.showJumpToTail).toBe(false)
  const stoppedAt = scroller.scrollTop
  expect(stoppedAt).toBeLessThan(-100)

  // Tap without scrolling to cancel the glide where it is.
  act(() => {
    scroller.dispatch('pointerdown', { pointerType: 'touch', pointerId: 1 })
    scroller.dispatch('touchstart', { touches: [{}] })
    scroller.dispatch('touchend', { touches: [] })
    scroller.dispatch('pointerup', { pointerType: 'touch', pointerId: 1 })
    vi.advanceTimersByTime(500)
  })
  expect(scroller.scrollTop).toBe(stoppedAt)
  expect(latestTail?.pageListProps.isFollowing()).toBe(false)
  expect(latestTail?.showJumpToTail).toBe(true)

  // Streamed growth holds the stopped position instead of snapping back to the old pre-jump offset.
  act(() => {
    scroller.setHeights([150, 150, 150, 250], ['r0', 'r1', 'r2', 'r3'])
    renderer!.update(
      <Harness
        scope={scope}
        rows={[
          makeChatTestMessage('r0'),
          makeChatTestMessage('r1'),
          makeChatTestMessage('r2'),
          makeChatTestMessage('r3', 'v2')
        ]}
      />
    )
  })
  expect(scroller.scrollTop).toBeCloseTo(stoppedAt - 100, 6)
  expect(latestTail?.showJumpToTail).toBe(true)

  // Jump again and tap once inside AT_TAIL_SLOP (1..80px): finish landing at the end and keep following.
  act(() => {
    latestTail?.jumpToTail()
    vi.advanceTimersByTime(368)
  })
  expect(scroller.scrollTop).toBeGreaterThan(-80)
  expect(scroller.scrollTop).toBeLessThan(-1)

  act(() => {
    scroller.dispatch('pointerdown', { pointerType: 'touch', pointerId: 2 })
    scroller.dispatch('touchstart', { touches: [{}] })
    scroller.dispatch('touchend', { touches: [] })
    scroller.dispatch('pointerup', { pointerType: 'touch', pointerId: 2 })
    vi.advanceTimersByTime(500)
  })
  expect(Math.abs(scroller.scrollTop)).toBe(0)
  expect(latestTail?.pageListProps.isFollowing()).toBe(true)
  expect(latestTail?.showJumpToTail).toBe(false)
})
