import {
  createElement,
  isValidElement,
  useLayoutEffect,
  useMemo,
  useRef,
  type ReactElement,
  type ReactNode
} from 'react'
import type { NativeScrollEvent, NativeSyntheticEvent, ScrollViewProps } from 'react-native'
import type { NativeChatMessage } from '../../../../../../src/shared/native-chat/native-chat-types'
import { MobileNativeChatPageList } from './MobileNativeChatPageList'
import {
  mobileNativeChatRowBoxProps,
  mobileNativeChatRowId,
  type MobileNativeChatScrollNode
} from './mobile-native-chat-reading-place'
import {
  useMobileNativeChatTailFollow,
  type MobileNativeChatListHandle,
  type MobileNativeChatTailFollow
} from './use-mobile-native-chat-tail-follow'

type Listener = (event: Event) => void

export type FakePageListScroller = MobileNativeChatScrollNode & {
  addEventListener: (type: string, listener: Listener) => void
  removeEventListener: (type: string, listener: Listener) => void
  dispatch: (type: string, init?: Record<string, unknown>) => void
  writes: number[]
  triggerScroll: () => void
  setHeights: (next: readonly number[], keys: readonly string[]) => void
  syncLayout: (drawnIds: readonly string[], spacerHeight: number) => void
}

export function createPageListScrollEvent(
  y: number,
  height: number,
  viewHeight: number
): NativeSyntheticEvent<NativeScrollEvent> {
  const nativeEvent: NativeScrollEvent = {
    contentInset: { top: 0, left: 0, bottom: 0, right: 0 },
    contentOffset: { x: 0, y },
    contentSize: { width: 320, height },
    layoutMeasurement: { width: 320, height: viewHeight },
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

export function createFakePageListScroller(options: {
  viewHeight: number
  initialKeys?: readonly string[]
  initialHeights?: readonly number[]
  heightOf?: (key: string) => number
  getOnScroll?: () => ScrollViewProps['onScroll']
}): FakePageListScroller {
  const { viewHeight, heightOf, getOnScroll } = options
  const listeners = new Map<string, Set<Listener>>()
  const writes: number[] = []
  let rowKeys = [...(options.initialKeys ?? [])]
  let prefix: number[] = [0]
  let spacer = 0
  let scrollTopValue = 0

  const rebuildPrefix = (heights: readonly number[]) => {
    prefix = [0]
    for (let i = 0; i < heights.length; i += 1) {
      prefix.push(prefix[i]! + heights[i]!)
    }
  }
  if (options.initialHeights) {
    rebuildPrefix(options.initialHeights)
  } else if (heightOf && rowKeys.length > 0) {
    rebuildPrefix(rowKeys.map(heightOf))
  }

  const drawnHeight = () => prefix.at(-1) ?? 0
  const totalHeight = () => Math.max(viewHeight, drawnHeight() + spacer)
  const viewTop = () => totalHeight() - viewHeight + scrollTopValue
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
      scrollTopValue = value
      writes.push(value)
    },
    clientHeight: viewHeight,
    get scrollHeight() {
      return totalHeight()
    },
    getBoundingClientRect: () => ({ top: 0, bottom: viewHeight }),
    getAttribute: () => null,
    querySelectorAll: () => [],
    querySelector: (selector: string) =>
      selector === `[${rowBoxAttr}]`
        ? {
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
      getOnScroll?.()?.(
        createPageListScrollEvent(
          Math.max(0, totalHeight() - viewHeight + scrollTopValue),
          totalHeight(),
          viewHeight
        )
      )
    },
    setHeights: (next, keys) => {
      rowKeys = [...keys]
      spacer = 0
      rebuildPrefix(next)
    },
    syncLayout: (drawnIds, spacerHeight) => {
      rowKeys = [...drawnIds]
      spacer = spacerHeight
      if (heightOf) {
        rebuildPrefix(rowKeys.map(heightOf))
      }
    }
  }
}

export function makeChatTestMessage(id: string, text = id): NativeChatMessage {
  return {
    id,
    role: 'assistant',
    blocks: [{ type: 'text', text }],
    timestamp: null,
    source: 'transcript'
  }
}

export function PageListTestRow({ id, text }: { id: string; text: string }): ReactElement {
  return createElement('span', { 'data-row': id }, text)
}

type LayoutElementProps = {
  id?: unknown
  style?: { height?: unknown }
  children?: ReactNode
  'data-chat-bottom-spacer'?: unknown
}

export function extractPageListLayout(node: ReactNode): {
  drawnIds: string[]
  spacerHeight: number
} {
  const drawnIds: string[] = []
  let spacerHeight = 0
  const walk = (item: ReactNode) => {
    if (Array.isArray(item)) {
      for (const child of item) {
        walk(child)
      }
      return
    }
    if (!isValidElement<LayoutElementProps>(item)) {
      return
    }
    const { props } = item
    if (item.type === PageListTestRow && typeof props.id === 'string') {
      drawnIds.push(props.id)
      return
    }
    if (item.type === 'div' && 'data-chat-bottom-spacer' in props) {
      spacerHeight = Number(props.style?.height ?? 0)
      return
    }
    if (props.children !== undefined) {
      walk(props.children)
    }
  }
  walk(node)
  return { drawnIds, spacerHeight }
}

export function PageListTestHarness({
  scope,
  rows,
  resolveRow,
  turnLive,
  currentKey,
  header = null,
  onFollowing,
  onTail
}: {
  scope: string
  rows: readonly NativeChatMessage[]
  resolveRow?: Parameters<typeof MobileNativeChatPageList>[0]['resolveRow']
  turnLive?: boolean
  /** The key a row has now, for one that was drawn under an earlier key. */
  currentKey?: (key: string) => string
  header?: ReactElement | null
  onFollowing?: (isFollowing: () => boolean) => void
  onTail?: (tail: MobileNativeChatTailFollow) => void
}): ReactElement {
  const tail = useMobileNativeChatTailFollow({
    scopeKey: scope,
    hasItems: rows.length > 0,
    turnLive
  })
  useLayoutEffect(() => {
    onFollowing?.(tail.pageListProps.isFollowing)
    onTail?.(tail)
  })
  const rowKeys = useMemo(
    () => ({
      scope,
      keyOf: (row: NativeChatMessage) => row.id,
      current: currentKey ?? ((key: string) => key),
      placement: () => 'row'
    }),
    [scope, currentKey]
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
    header,
    footer: null,
    emptyStateView: null,
    onScroll: () => {},
    renderItem: ({ item }) =>
      createElement(PageListTestRow, {
        id: item.id,
        text: item.blocks[0]?.type === 'text' ? item.blocks[0].text : item.id
      })
  })
}
