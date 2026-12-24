import {
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
  type ComponentProps,
  type ReactElement
} from 'react'
import { FlatList, Platform } from 'react-native'
import type { LegacyComposedGesture } from 'react-native-gesture-handler'
import { MobileNativeChatPinchZoom } from './viewport/mobile-native-chat-pinch-zoom'
import type { MobileNativeChatRowKeys } from './projection/mobile-native-chat-row-keys'
import { MobileNativeChatPageList } from './viewport/MobileNativeChatPageList'
import type { NativeChatMessage } from '../../../../../src/shared/native-chat/native-chat-types'
import {
  NativeJumpContext,
  PreviousMessageCell,
  withOwnedScroll,
  type NativeJumpBag
} from './mobile-native-chat-native-jump'
import {
  PREVIOUS_MESSAGE_ALIGN_PX,
  applyTrailingStop,
  previousMessageChained,
  previousMessageTarget,
  tailOffsetBeforeFirstScroll
} from './mobile-native-chat-previous-message'
import {
  createMobileNativeChatRowVisibilityStore,
  MobileNativeChatRowVisibilityContext
} from './viewport/mobile-native-chat-row-visibility'
import {
  MobileNativeChatPromptCardStateContext,
  type MobileNativeChatPromptCardState
} from './messages/mobile-native-chat-prompt-card-state'
import {
  mobileNativeChatRowAnchor,
  type MobileNativeChatListHandle,
  type MobileNativeChatTailFollow
} from './viewport/use-mobile-native-chat-tail-follow'

type PageProps = ComponentProps<typeof MobileNativeChatPageList>
type ChatRow = PageProps['rows'][number]
type OnViewableItemsChanged = NonNullable<
  ComponentProps<typeof FlatList<ChatRow>>['onViewableItemsChanged']
>

// FlatList rejects runtime changes to viewabilityConfig, so keep it module-scoped.
const VIEWABILITY_CONFIG = { itemVisiblePercentThreshold: 1, minimumViewTime: 0 } as const
// Preload one row beyond the viewport so images settle before scrolling into view while far rows stay unloaded.
const ROW_VISIBILITY_LOOKAHEAD = 1

type Props = Pick<
  PageProps,
  | 'itemJump'
  | 'rows'
  | 'roots'
  | 'renderItem'
  | 'runs'
  | 'resolveRow'
  | 'layoutKey'
  | 'contentContainerStyle'
  | 'header'
  | 'footer'
  | 'emptyStateView'
  | 'onScroll'
  | 'onNearTop'
> & {
  tail: MobileNativeChatTailFollow
  rowKeys: MobileNativeChatRowKeys
  /** With a header, the row below it anchors the native list's visible content. */
  hasHeader: boolean
  pinchGesture: LegacyComposedGesture
  /** The answer card's state, for the rows that would repeat its question. */
  promptCardState: MobileNativeChatPromptCardState | null
}

export function MobileNativeChatRowList(props: Props): ReactElement {
  return (
    <MobileNativeChatPromptCardStateContext value={props.promptCardState}>
      <MobileNativeChatRows {...props} />
    </MobileNativeChatPromptCardStateContext>
  )
}

function MobileNativeChatRows(props: Props): ReactElement {
  if (Platform.OS === 'web') {
    const { tail, rowKeys, rows, renderItem, contentContainerStyle, onScroll, footer } = props
    const { header, emptyStateView, roots, runs, resolveRow, layoutKey, onNearTop, itemJump } =
      props
    return (
      <MobileNativeChatPinchZoom gesture={props.pinchGesture}>
        <MobileNativeChatPageList
          {...tail.pageListProps}
          {...{
            rows,
            rowKeys,
            roots,
            renderItem,
            runs,
            resolveRow,
            contentContainerStyle,
            layoutKey
          }}
          {...{ header, footer, emptyStateView, onScroll, onNearTop, itemJump }}
        />
      </MobileNativeChatPinchZoom>
    )
  }
  return <MobileNativeChatNativeRowList {...props} />
}

function MobileNativeChatNativeRowList({
  tail,
  rowKeys,
  rows,
  renderItem,
  contentContainerStyle,
  onScroll,
  footer,
  header,
  emptyStateView,
  hasHeader,
  pinchGesture
}: Props): ReactElement {
  const [visibility] = useState(createMobileNativeChatRowVisibilityStore)
  const listRef = useRef({ rows, keyOf: rowKeys.keyOf })
  useLayoutEffect(() => {
    listRef.current = { rows, keyOf: rowKeys.keyOf }
  }, [rows, rowKeys.keyOf])
  const onViewableItemsChanged = useCallback<OnViewableItemsChanged>(
    ({ viewableItems }) => {
      const next = new Set<string>()
      let minIndex = Number.POSITIVE_INFINITY
      let maxIndex = -1
      let anchor: { index: number; key: string } | null = null
      for (const token of viewableItems) {
        if (token.isViewable && token.key) {
          next.add(token.key)
          if (typeof token.index === 'number') {
            anchor ??= { index: token.index, key: token.key }
            if (token.index < minIndex) {
              minIndex = token.index
            }
            if (token.index > maxIndex) {
              maxIndex = token.index
            }
          }
        }
      }
      if (anchor && maxIndex >= minIndex) {
        const { rows: currentRows, keyOf } = listRef.current
        const matched = currentRows[anchor.index]
        // Skip look-ahead if VirtualizedList fired synchronously before listRef synced with new data.
        if (matched && keyOf(matched) === anchor.key) {
          const start = Math.max(0, minIndex - ROW_VISIBILITY_LOOKAHEAD)
          const end = Math.min(currentRows.length - 1, maxIndex + ROW_VISIBILITY_LOOKAHEAD)
          for (let i = start; i <= end; i += 1) {
            const row = currentRows[i]
            if (row) {
              next.add(keyOf(row))
            }
          }
        }
      }
      visibility.setVisible(next)
    },
    [visibility]
  )
  const flatRef = useRef<FlatList<NativeChatMessage>>(null)
  const bag = useRef<NativeJumpBag | null>(null)
  if (bag.current === null) {
    bag.current = {
      layouts: new Map(),
      heights: new Map(),
      contentOffsetY: 0,
      viewportHeight: 0,
      offsetTrusted: false,
      stoppedAt: null,
      suppressMomentum: false,
      retry: null,
      inflightKey: null,
      ownScroll: false,
      refreshFrame: 0,
      jumpFrame: 0,
      rows,
      keyOf: rowKeys.keyOf,
      refresh: tail.refreshPreviousMessage,
      flatRef
    }
  }
  const jump = bag.current
  jump.rows = rows
  jump.keyOf = rowKeys.keyOf
  jump.refresh = tail.refreshPreviousMessage
  const attach = tail.listProps.ref

  useLayoutEffect(() => {
    const readingOffset = () => {
      const bottoms: number[] = []
      for (const [key, y] of jump.layouts) {
        bottoms.push(y + (jump.heights.get(key) ?? 0))
      }
      // A fresh list reports offset 0 while it is painted on the tail. Trust 0 only after a real move.
      return tailOffsetBeforeFirstScroll(
        jump.offsetTrusted,
        jump.contentOffsetY,
        jump.viewportHeight,
        bottoms
      )
    }
    const measure = (keys: readonly string[], offset: number) => {
      return keys.map((key) => {
        const y = jump.layouts.get(key)
        return y === undefined ? { key } : { key, top: y - offset }
      })
    }
    const stopAt = (offset: number) => {
      jump.stoppedAt = offset
      jump.suppressMomentum = true
      withOwnedScroll(jump, () => {
        flatRef.current?.scrollToOffset({ offset, animated: false })
      })
      jump.suppressMomentum = false
    }
    const handle: MobileNativeChatListHandle = {
      scrollToEnd: (params) => {
        // A later layout of the old row must not pull the reader back.
        jump.retry = null
        jump.inflightKey = null
        flatRef.current?.scrollToEnd(params)
      },
      scrollToOffset: (params) => {
        jump.retry = null
        jump.inflightKey = null
        flatRef.current?.scrollToOffset(params)
      },
      hasPreviousMessage: (keys) => previousMessageTarget(measure(keys, readingOffset())) !== null,
      revealPreviousMessage: (keys, animated) => {
        const fromKey = jump.inflightKey
        // Stop before measuring. A second scroll in this same turn is dropped on iOS, so the jump waits a frame.
        const place = readingOffset()
        stopAt(place)
        const measured = measure(keys, place)
        const target = fromKey
          ? previousMessageChained(measured, fromKey)
          : previousMessageTarget(measured)
        if (!target) {
          return
        }
        const rowIndex = new Map(jump.rows.map((row, index) => [jump.keyOf(row), index]))
        const chosen = applyTrailingStop(
          target,
          fromKey,
          measured,
          (key) => rowIndex.get(key) ?? -1,
          jump.rows.map((row) => {
            const y = jump.layouts.get(jump.keyOf(row))
            return y === undefined ? undefined : y - place
          })
        )
        const key = 'key' in chosen ? chosen.key : chosen.pendingKey
        const index = rowIndex.get(key) ?? -1
        if (index === -1) {
          return
        }
        // Commit the next row and retire any prior retry before the deferred jump.
        jump.retry = null
        jump.inflightKey = key
        if (jump.jumpFrame !== 0) {
          cancelAnimationFrame(jump.jumpFrame)
        }
        jump.jumpFrame = requestAnimationFrame(() => {
          jump.jumpFrame = 0
          if (jump.inflightKey !== key) {
            return
          }
          const currentIndex = jump.rows.findIndex((row) => jump.keyOf(row) === key)
          if (currentIndex === -1) {
            jump.inflightKey = null
            return
          }
          const currentY = jump.layouts.get(key)
          withOwnedScroll(jump, () => {
            if (currentY !== undefined && 'key' in chosen && (currentY > 0 || currentIndex === 0)) {
              jump.retry = null
              flatRef.current?.scrollToOffset({ offset: currentY, animated })
            } else {
              jump.retry = { key, index: currentIndex, left: 2, animated }
              flatRef.current?.scrollToIndex({ index: currentIndex, viewPosition: 0, animated })
            }
          })
        })
      }
    }
    attach(handle)
    return () => {
      attach(null)
      jump.retry = jump.inflightKey = null
      ;[jump.refreshFrame, jump.jumpFrame].forEach((f) => f && cancelAnimationFrame(f))
      jump.refreshFrame = jump.jumpFrame = 0
    }
  }, [attach, jump])

  return (
    <MobileNativeChatRowVisibilityContext value={visibility}>
      <MobileNativeChatPinchZoom gesture={pinchGesture}>
        <NativeJumpContext.Provider value={jump}>
          <FlatList
            ref={flatRef}
            // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: FlatList passes the native cell event and layout props its own cell forwards.
            CellRendererComponent={PreviousMessageCell as never}
            data={rows}
            keyExtractor={rowKeys.keyOf}
            renderItem={renderItem}
            initialNumToRender={16}
            maxToRenderPerBatch={8}
            windowSize={7}
            updateCellsBatchingPeriod={50}
            contentContainerStyle={contentContainerStyle}
            // Let link/file taps land while the composer keyboard is up
            // instead of being swallowed by the dismiss gesture.
            keyboardShouldPersistTaps="handled"
            onScroll={(event) => {
              const y = event.nativeEvent.contentOffset.y
              jump.contentOffsetY = y
              jump.viewportHeight =
                event.nativeEvent.layoutMeasurement?.height || jump.viewportHeight
              jump.offsetTrusted ||= y > 0
              onScroll(event)
            }}
            onScrollToIndexFailed={(info) => {
              const pending = jump.retry
              if (!pending) {
                return
              }
              const findIndex = () => jump.rows.findIndex((row) => jump.keyOf(row) === pending.key)
              const clearPending = () => {
                jump.retry = null
                jump.inflightKey = jump.inflightKey === pending.key ? null : jump.inflightKey
              }
              const currentIndex = findIndex()
              if (pending.left <= 0 || currentIndex === -1) {
                return clearPending()
              }
              pending.left -= 1
              if (info.averageItemLength > 0) {
                const offset = info.averageItemLength * currentIndex
                withOwnedScroll(jump, () =>
                  flatRef.current?.scrollToOffset({ offset, animated: pending.animated })
                )
              }
              requestAnimationFrame(() => {
                if (jump.retry !== pending) {
                  return
                }
                const retryIndex = findIndex()
                if (retryIndex === -1) {
                  return clearPending()
                }
                withOwnedScroll(jump, () =>
                  flatRef.current?.scrollToIndex({
                    index: retryIndex,
                    viewPosition: 0,
                    animated: pending.animated
                  })
                )
              })
            }}
            onScrollBeginDrag={() => {
              if (jump.ownScroll) {
                return
              }
              jump.offsetTrusted = true
              jump.retry = null
              jump.inflightKey = null
              tail.beginUserScroll()
            }}
            onScrollEndDrag={tail.endUserDrag}
            onMomentumScrollBegin={tail.beginMomentum}
            onMomentumScrollEnd={(event) => {
              const offset = event.nativeEvent.contentOffset.y
              jump.contentOffsetY = offset
              jump.offsetTrusted ||= offset > 0
              if (jump.suppressMomentum || jump.ownScroll) {
                return
              }
              const landed = jump.inflightKey ? jump.layouts.get(jump.inflightKey) : undefined
              // The stop along the way is short of the committed row. Only a real landing ends the chain.
              if (landed !== undefined && Math.abs(offset - landed) <= PREVIOUS_MESSAGE_ALIGN_PX) {
                jump.inflightKey = null
              } else if (
                jump.inflightKey &&
                jump.stoppedAt !== null &&
                Math.abs(offset - jump.stoppedAt) <= PREVIOUS_MESSAGE_ALIGN_PX
              ) {
                return
              }
              tail.endMomentum(event)
            }}
            scrollEventThrottle={32}
            onContentSizeChange={tail.pinToTailAfterContentResize}
            onLayout={(event) => {
              jump.viewportHeight = event.nativeEvent.layout.height
              tail.pinToTail(event)
            }}
            maintainVisibleContentPosition={mobileNativeChatRowAnchor(hasHeader)}
            viewabilityConfig={VIEWABILITY_CONFIG}
            onViewableItemsChanged={onViewableItemsChanged}
            ListHeaderComponent={header ?? undefined}
            ListFooterComponent={footer ?? undefined}
            ListEmptyComponent={emptyStateView ?? undefined}
          />
        </NativeJumpContext.Provider>
      </MobileNativeChatPinchZoom>
    </MobileNativeChatRowVisibilityContext>
  )
}
