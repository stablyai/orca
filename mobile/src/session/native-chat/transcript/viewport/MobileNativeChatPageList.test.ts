// @vitest-environment happy-dom
import {
  createElement,
  isValidElement,
  useLayoutEffect,
  useMemo,
  useRef,
  type ReactElement,
  type ReactNode,
  type Ref
} from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { NativeScrollEvent, NativeSyntheticEvent, ScrollViewProps } from 'react-native'
import type { NativeChatMessage } from '../../../../../../src/shared/native-chat/native-chat-types'
import type { MobileNativeChatRowKeys } from '../projection/mobile-native-chat-row-keys'
import { MobileNativeChatPageList } from './MobileNativeChatPageList'
import {
  mobileNativeChatRowBoxProps,
  mobileNativeChatRowId,
  type MobileNativeChatScrollNode
} from './mobile-native-chat-reading-place'
import { forgetMobileNativeChatPlace } from './use-mobile-native-chat-place-keeper'
import {
  useMobileNativeChatTailFollow,
  type MobileNativeChatListHandle,
  type MobileNativeChatTailFollow
} from './use-mobile-native-chat-tail-follow'

vi.mock('react-native', () => ({
  Platform: { OS: 'web' },
  Easing: { bezier: () => (t: number) => t }
}))

type Listener = (event: Event) => void
type FakeScroller = MobileNativeChatScrollNode & {
  addEventListener: (type: string, listener: Listener) => void
  removeEventListener: (type: string, listener: Listener) => void
  dispatch: (type: string, init?: Record<string, unknown>) => void
  writes: number[]
  triggerScroll: () => void
  setHeights: (updates: ReadonlyMap<string, number>) => void
  syncLayout: (drawnIds: readonly string[], spacerHeight: number) => void
  consumeClamped: () => boolean
}

const IOS_WEBKIT_UA =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148'
const VIEW_HEIGHT = 700

let activeScroller: FakeScroller | null = null
let activeOnScroll: ScrollViewProps['onScroll']
let lastLayoutIds: string[] = []
let lastLayoutSpacer = 0

function createScrollEvent(
  y: number,
  height: number,
  viewHeight: number
): NativeSyntheticEvent<NativeScrollEvent> {
  return {
    nativeEvent: {
      contentInset: { top: 0, left: 0, bottom: 0, right: 0 },
      contentOffset: { x: 0, y },
      contentSize: { width: 390, height },
      layoutMeasurement: { width: 390, height: viewHeight },
      zoomScale: 1
    },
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

function createFakeScroller(initialHeights: ReadonlyMap<string, number>): FakeScroller {
  const listeners = new Map<string, Set<Listener>>()
  const writes: number[] = []
  const heights = new Map(initialHeights)
  let rowKeys: string[] = []
  let prefix: number[] = [0]
  let spacer = 0
  let scrollTopValue = 0
  let clampedPending = false
  const rowBoxStyle = { paddingTop: '', marginBottom: '' }

  const rebuildPrefix = () => {
    prefix = [0]
    for (let i = 0; i < rowKeys.length; i += 1) {
      prefix.push(prefix[i]! + (heights.get(rowKeys[i]!) ?? 0))
    }
  }
  const marginBottom = () => Number.parseFloat(rowBoxStyle.marginBottom) || 0
  const drawnHeight = () => prefix.at(-1) ?? 0
  const totalHeight = () => Math.max(VIEW_HEIGHT, drawnHeight() + marginBottom() + spacer)
  const limit = () => Math.min(0, VIEW_HEIGHT - totalHeight())
  const clamp = () => {
    const min = limit()
    if (scrollTopValue < min) {
      scrollTopValue = min
      clampedPending = true
    }
  }
  const viewTop = () => totalHeight() - VIEW_HEIGHT + scrollTopValue
  const rowBoxAttr = Object.keys(mobileNativeChatRowBoxProps)[0]!
  const makeRow = (key: string, at: number) => ({
    getBoundingClientRect: () => ({
      top: prefix[at]! - viewTop(),
      bottom: prefix[at + 1]! - viewTop()
    }),
    getAttribute: (name: string) => (name === 'data-testid' ? mobileNativeChatRowId(key) : null),
    querySelectorAll: () => [],
    nextElementSibling: null
  })

  return {
    get scrollTop() {
      return scrollTopValue
    },
    set scrollTop(value: number) {
      scrollTopValue = Math.min(0, Math.max(limit(), value))
      writes.push(scrollTopValue)
    },
    clientHeight: VIEW_HEIGHT,
    get scrollHeight() {
      return totalHeight()
    },
    getBoundingClientRect: () => ({ top: 0, bottom: VIEW_HEIGHT }),
    getAttribute: () => null,
    querySelectorAll: () => [],
    querySelector: (selector: string) =>
      selector === `[${rowBoxAttr}]`
        ? {
            style: rowBoxStyle,
            getBoundingClientRect: () => ({
              top: -viewTop(),
              bottom: drawnHeight() - viewTop()
            }),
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
        createScrollEvent(
          Math.max(0, totalHeight() - VIEW_HEIGHT + scrollTopValue),
          totalHeight(),
          VIEW_HEIGHT
        )
      )
    },
    setHeights: (updates) => {
      for (const [key, height] of updates) {
        heights.set(key, height)
      }
      rebuildPrefix()
      clamp()
    },
    syncLayout: (drawnIds, spacerHeight) => {
      rowKeys = [...drawnIds]
      spacer = spacerHeight
      rebuildPrefix()
      clamp()
    },
    consumeClamped: () => {
      const was = clampedPending
      clampedPending = false
      return was
    }
  }
}

function RowProbe({ id }: { id: string }): ReactElement {
  return createElement('span', { 'data-row': id }, id)
}

function LayoutSync({ ids, spacer }: { ids: string[]; spacer: number }): null {
  useLayoutEffect(() => {
    lastLayoutIds = ids
    lastLayoutSpacer = spacer
    activeScroller?.syncLayout(ids, spacer)
  })
  return null
}

type WalkProps = {
  id?: unknown
  style?: { height?: unknown }
  children?: ReactNode
  'data-chat-bottom-spacer'?: unknown
}

function walkTree(node: ReactNode, ids: string[], spacerRef: { value: number }): void {
  if (Array.isArray(node)) {
    for (const child of node) {
      walkTree(child, ids, spacerRef)
    }
    return
  }
  if (!isValidElement<WalkProps>(node)) {
    return
  }
  if (node.type === RowProbe && typeof node.props.id === 'string') {
    ids.push(node.props.id)
    return
  }
  if (node.type === 'div' && 'data-chat-bottom-spacer' in node.props) {
    spacerRef.value = Number(node.props.style?.height ?? 0)
    return
  }
  if (node.props.children !== undefined) {
    walkTree(node.props.children, ids, spacerRef)
  }
}

vi.mock('./MobileNativeChatPageScroll', () => ({
  MobileNativeChatPageScroll: ({
    ref,
    children,
    onScroll
  }: ScrollViewProps & {
    ref?: Ref<{ getScrollableNode: () => unknown; getInnerViewNode: () => unknown }>
  }) => {
    activeOnScroll = onScroll
    const handle = { getScrollableNode: () => activeScroller, getInnerViewNode: () => null }
    if (typeof ref === 'function') {
      ref(handle)
    } else if (ref && 'current' in ref) {
      ref.current = handle
    }
    const ids: string[] = []
    const spacerRef = { value: 0 }
    walkTree(children, ids, spacerRef)
    return createElement(
      'ScrollView',
      null,
      createElement(LayoutSync, { ids, spacer: spacerRef.value }),
      children
    )
  }
}))

function makeMessage(id: string): NativeChatMessage {
  return {
    id,
    role: 'assistant',
    blocks: [{ type: 'text', text: id }],
    timestamp: null,
    source: 'transcript'
  }
}

function makeFoldedResolver(isFolded: (index: number) => boolean) {
  return (index: number) => ({
    foldedAway: isFolded(index),
    hasReceipt: false,
    joinsWorkRun: false,
    turnStatus: null,
    reasoningExpanded: false,
    userMessageOpen: false,
    turnDiff: undefined,
    workRun: undefined,
    rowGap: 0
  })
}

let renderer: ReactTestRenderer | null = null
let latestTail: MobileNativeChatTailFollow | null = null
const scopes = new Set<string>()

function Harness({
  scope,
  rows,
  resolveRow
}: {
  scope: string
  rows: readonly NativeChatMessage[]
  resolveRow?: Parameters<typeof MobileNativeChatPageList>[0]['resolveRow']
}): ReactElement {
  const tail = useMobileNativeChatTailFollow({ scopeKey: scope, hasItems: rows.length > 0 })
  useLayoutEffect(() => {
    latestTail = tail
  })
  const rowKeys = useMemo<MobileNativeChatRowKeys>(
    () => ({
      scope,
      messages: rows,
      keyOf: (row) => row.id,
      current: (key) => key,
      placement: () => 'row'
    }),
    [scope, rows]
  )
  const listRef = useRef<MobileNativeChatListHandle | null>(null)
  return createElement(MobileNativeChatPageList, {
    ...tail.pageListProps,
    ref: (handle: MobileNativeChatListHandle | null) => {
      listRef.current = handle
      tail.pageListProps.ref(handle)
    },
    rows,
    rowKeys,
    resolveRow,
    layoutKey: '1:default:normal',
    contentContainerStyle: undefined,
    header: null,
    footer: null,
    emptyStateView: null,
    onScroll: () => {},
    renderItem: ({ item }) => createElement(RowProbe, { id: item.id })
  })
}

function tailState(scroller: FakeScroller) {
  return {
    scrollTop: Math.abs(scroller.scrollTop) === 0 ? 0 : scroller.scrollTop,
    isFollowing: latestTail?.pageListProps.isFollowing(),
    showJumpToTail: latestTail?.showJumpToTail
  }
}

function mountChat(
  scope: string,
  rows: readonly NativeChatMessage[],
  heights: ReadonlyMap<string, number>,
  resolveRow?: Parameters<typeof MobileNativeChatPageList>[0]['resolveRow']
): FakeScroller {
  scopes.add(scope)
  const scroller = createFakeScroller(heights)
  activeScroller = scroller
  act(() => {
    renderer = create(createElement(Harness, { scope, rows, resolveRow }))
  })
  return scroller
}

function scrollDeepUp(scroller: FakeScroller): void {
  for (const target of [-2500, -5000, -7500, -10000]) {
    act(() => {
      scroller.scrollTop = target
      scroller.triggerScroll()
      vi.advanceTimersByTime(350)
    })
  }
}

function tapScroller(scroller: FakeScroller, pointerId: number): void {
  scroller.dispatch('pointerdown', { pointerType: 'touch', pointerId })
  scroller.dispatch('touchstart', { touches: [{}] })
  scroller.dispatch('touchend', { touches: [] })
  scroller.dispatch('pointerup', { pointerType: 'touch', pointerId })
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-12-29T12:00:00Z'))
  vi.stubGlobal('navigator', { userAgent: IOS_WEBKIT_UA })
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) =>
    Number(setTimeout(() => cb(performance.now()), 16))
  )
  vi.stubGlobal('cancelAnimationFrame', (id: number) => clearTimeout(id))
  lastLayoutIds = []
  lastLayoutSpacer = 0
})

afterEach(() => {
  act(() => renderer?.unmount())
  renderer = null
  activeScroller = null
  activeOnScroll = undefined
  latestTail = null
  for (const scope of scopes) {
    forgetMobileNativeChatPlace(scope)
  }
  scopes.clear()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

it('finishes easeToEnd when resetting to a folded tail clamps scrollTop outside AT_TAIL_SLOP', () => {
  const rows = Array.from({ length: 120 }, (_, i) => makeMessage(`r${i}`))
  const heights = new Map(rows.map((row, i) => [row.id, i < 96 ? 150 : i < 116 ? 0 : 250]))
  const scroller = mountChat(
    'jump-clamp-outside-slop',
    rows,
    heights,
    makeFoldedResolver((i) => i >= 96 && i < 116)
  )

  scrollDeepUp(scroller)
  expect(lastLayoutSpacer).toBeGreaterThan(0)
  expect(latestTail?.showJumpToTail).toBe(true)

  act(() => {
    latestTail?.jumpToTail()
  })
  expect(scroller.consumeClamped()).toBe(true)
  expect(scroller.scrollTop).toBe(-300)
  act(() => {
    scroller.triggerScroll()
    vi.advanceTimersByTime(600)
  })
  expect(tailState(scroller)).toEqual({ scrollTop: 0, isFollowing: true, showJumpToTail: false })
})

it('finishes easeToEnd when resetting to a folded tail clamps inside AT_TAIL_SLOP without hiding the button early', () => {
  const rows = Array.from({ length: 120 }, (_, i) => makeMessage(`r${i}`))
  const heights = new Map(rows.map((row, i) => [row.id, i < 96 ? 150 : i < 119 ? 0 : 750]))
  const scroller = mountChat(
    'jump-clamp-inside-slop',
    rows,
    heights,
    makeFoldedResolver((i) => i >= 96 && i < 119)
  )

  scrollDeepUp(scroller)
  expect(lastLayoutSpacer).toBeGreaterThan(0)
  expect(latestTail?.showJumpToTail).toBe(true)

  act(() => {
    latestTail?.jumpToTail()
  })
  expect(scroller.consumeClamped()).toBe(true)
  expect(scroller.scrollTop).toBe(-50)
  act(() => {
    scroller.triggerScroll()
    vi.advanceTimersByTime(600)
  })
  expect(tailState(scroller)).toEqual({ scrollTop: 0, isFollowing: true, showJumpToTail: false })
})

it('keeps easeToEnd running when a trailing scroll event fires at the same offset before frame 1', () => {
  const rows = Array.from({ length: 40 }, (_, i) => makeMessage(`r${i}`))
  const scroller = mountChat('jump-trailing-scroll', rows, new Map(rows.map((r) => [r.id, 150])))

  act(() => {
    scroller.scrollTop = -400
    scroller.triggerScroll()
  })
  expect(latestTail?.showJumpToTail).toBe(true)

  act(() => {
    latestTail?.jumpToTail()
    vi.advanceTimersByTime(5)
    scroller.triggerScroll()
    vi.advanceTimersByTime(600)
  })
  expect(tailState(scroller)).toEqual({ scrollTop: 0, isFollowing: true, showJumpToTail: false })
})

it('rebases and completes easeToEnd when layout shrinks mid-glide, including below viewport height', () => {
  const rows = Array.from({ length: 40 }, (_, i) => makeMessage(`r${i}`))
  const heights = new Map(rows.map((r) => [r.id, 150]))
  const scroller = mountChat('jump-mid-glide-shrink', rows, heights)

  act(() => {
    scroller.scrollTop = -2000
    scroller.triggerScroll()
    vi.advanceTimersByTime(350)
  })
  act(() => {
    latestTail?.jumpToTail()
    vi.advanceTimersByTime(32)
  })
  act(() => {
    const shrink = new Map(lastLayoutIds.map((id) => [id, 0]))
    for (const id of lastLayoutIds.slice(-4)) {
      shrink.set(id, 250)
    }
    scroller.setHeights(shrink)
    expect(scroller.consumeClamped()).toBe(true)
    expect(scroller.scrollTop).toBe(-300)
    scroller.triggerScroll()
    vi.advanceTimersByTime(600)
  })
  expect(tailState(scroller)).toEqual({ scrollTop: 0, isFollowing: true, showJumpToTail: false })

  // Shrink below clientHeight (scrollHeight <= clientHeight, limit = 0) mid-glide without looping.
  act(() => {
    scroller.setHeights(new Map(rows.map((r) => [r.id, 150])))
    scroller.scrollTop = -2000
    scroller.triggerScroll()
    vi.advanceTimersByTime(350)
  })
  const writesBefore = scroller.writes.length
  act(() => {
    latestTail?.jumpToTail()
    vi.advanceTimersByTime(32)
  })
  act(() => {
    scroller.setHeights(new Map(lastLayoutIds.map((id) => [id, 10])))
    expect(scroller.consumeClamped()).toBe(true)
    expect(scroller.scrollTop).toBe(0)
    scroller.triggerScroll()
    vi.advanceTimersByTime(600)
  })
  expect(tailState(scroller)).toEqual({ scrollTop: 0, isFollowing: true, showJumpToTail: false })
  expect(scroller.writes.length - writesBefore).toBeLessThan(10)
})

it('still interrupts easeToEnd on a reader tap or upward scroll (#77705)', () => {
  const rows = Array.from({ length: 10 }, (_, i) => makeMessage(`r${i}`))
  const scroller = mountChat('jump-reader-interrupt', rows, new Map(rows.map((r) => [r.id, 200])))

  act(() => {
    scroller.scrollTop = -250
    scroller.triggerScroll()
  })
  act(() => {
    latestTail?.jumpToTail()
    vi.advanceTimersByTime(64)
  })
  const stoppedAt = scroller.scrollTop
  expect(stoppedAt).toBeLessThan(-100)
  act(() => {
    tapScroller(scroller, 1)
    vi.advanceTimersByTime(500)
  })
  expect(tailState(scroller)).toEqual({
    scrollTop: stoppedAt,
    isFollowing: false,
    showJumpToTail: true
  })

  // Tap inside AT_TAIL_SLOP finishes landing at 0 and keeps following.
  act(() => {
    latestTail?.jumpToTail()
    vi.advanceTimersByTime(224)
  })
  expect(scroller.scrollTop).toBeGreaterThan(-80)
  expect(scroller.scrollTop).toBeLessThan(-1)
  act(() => {
    tapScroller(scroller, 2)
    vi.advanceTimersByTime(500)
  })
  expect(tailState(scroller)).toEqual({ scrollTop: 0, isFollowing: true, showJumpToTail: false })

  // Genuine upward scroll mid-glide interrupts easeToEnd.
  act(() => {
    scroller.scrollTop = -400
    scroller.triggerScroll()
  })
  act(() => {
    latestTail?.jumpToTail()
    vi.advanceTimersByTime(32)
    scroller.scrollTop -= 50
    scroller.triggerScroll()
    vi.advanceTimersByTime(500)
  })
  expect(scroller.scrollTop).toBeLessThan(-350)
  expect(latestTail?.pageListProps.isFollowing()).toBe(false)
  expect(latestTail?.showJumpToTail).toBe(true)
})
