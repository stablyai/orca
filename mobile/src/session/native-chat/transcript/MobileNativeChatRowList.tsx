import {
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ComponentProps,
  type ReactElement
} from 'react'
import { FlatList, Platform } from 'react-native'
import type { LegacyComposedGesture } from 'react-native-gesture-handler'
import { recomputeOn } from '../../../hooks/recompute-on'
import { createMobileNativeChatListJump } from './viewport/mobile-native-chat-list-jump'
import { MobileNativeChatPinchZoom } from './viewport/mobile-native-chat-pinch-zoom'
import type { MobileNativeChatRowKeys } from './projection/mobile-native-chat-row-keys'
import { MobileNativeChatPageList } from './viewport/MobileNativeChatPageList'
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
  type MobileNativeChatTailFollow
} from './viewport/use-mobile-native-chat-tail-follow'
import {
  MobileNativeChatReplySourceContext,
  type MobileNativeChatReplyQuote
} from './message-actions/mobile-native-chat-reply-source'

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
  | 'onUnderfilled'
> & {
  tail: MobileNativeChatTailFollow
  rowKeys: MobileNativeChatRowKeys
  /** With a header, the row below it anchors the native list's visible content. */
  hasHeader: boolean
  pinchGesture: LegacyComposedGesture
  /** The answer card's state, for the rows that would repeat its question. */
  promptCardState: MobileNativeChatPromptCardState | null
  abortItemJump?: () => void
  replySource?: (
    messageId: string,
    quote: MobileNativeChatReplyQuote,
    sourceMessageId?: string
  ) => void
}

export function MobileNativeChatRowList(props: Props): ReactElement {
  return (
    <MobileNativeChatPromptCardStateContext value={props.promptCardState}>
      <MobileNativeChatReplySourceContext value={props.replySource ?? null}>
        <MobileNativeChatRows {...props} />
      </MobileNativeChatReplySourceContext>
    </MobileNativeChatPromptCardStateContext>
  )
}

function MobileNativeChatRows(props: Props): ReactElement {
  const { tail, rowKeys, rows, renderItem, contentContainerStyle, onScroll, footer } = props
  const { header, emptyStateView } = props
  const [visibility] = useState(createMobileNativeChatRowVisibilityStore)
  const nativeList = useRef<FlatList<ChatRow> | null>(null)
  const attach = tail.listProps.ref
  const attachList = useCallback(
    (list: FlatList<ChatRow> | null) => {
      nativeList.current = list
      attach(list)
    },
    [attach]
  )
  const jump = useMemo(
    () => recomputeOn([rowKeys.scope], () => createMobileNativeChatListJump()),
    [rowKeys.scope]
  )
  const item = Platform.OS === 'web' ? undefined : props.itemJump
  const index = item ? rows.findIndex((row) => rowKeys.keyOf(row) === item.rowKey) : -1
  useLayoutEffect(() => jump.cancel, [jump])
  useLayoutEffect(() => {
    if (!item || index < 0 || !nativeList.current) {
      jump.cancel()
      return
    }
    if (jump.needsScroll({ rowKey: item.rowKey, index, complete: item.complete })) {
      tail.releaseFollow()
      nativeList.current.scrollToIndex({ index, animated: false })
    }
  }, [index, item, jump, tail.releaseFollow])
  const listRef = useRef({ rows, keyOf: rowKeys.keyOf })
  useLayoutEffect(() => {
    listRef.current = { rows, keyOf: rowKeys.keyOf }
  }, [rows, rowKeys.keyOf])
  const onViewableItemsChanged = useCallback<OnViewableItemsChanged>(
    ({ viewableItems }) => {
      jump.visible(viewableItems)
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
    [jump, visibility]
  )
  if (Platform.OS === 'web') {
    const { roots, runs, resolveRow, layoutKey, onNearTop, onUnderfilled, itemJump } = props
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
          {...{ header, footer, emptyStateView, onScroll, onNearTop, onUnderfilled, itemJump }}
        />
      </MobileNativeChatPinchZoom>
    )
  }
  return (
    <MobileNativeChatRowVisibilityContext value={visibility}>
      <MobileNativeChatPinchZoom gesture={props.pinchGesture}>
        <FlatList
          ref={attachList}
          onScrollToIndexFailed={({ index: failed, averageItemLength }) => {
            const list = nativeList.current
            if (
              list &&
              jump.unmeasured(failed, () => list.scrollToIndex({ index: failed, animated: false }))
            ) {
              list.scrollToOffset({ offset: averageItemLength * failed, animated: false })
            }
          }}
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
          onScroll={onScroll}
          onScrollBeginDrag={() => {
            jump.cancel()
            props.abortItemJump?.()
            tail.beginUserScroll()
          }}
          onScrollEndDrag={tail.endUserDrag}
          onMomentumScrollBegin={tail.beginMomentum}
          onMomentumScrollEnd={tail.endMomentum}
          scrollEventThrottle={32}
          onContentSizeChange={tail.pinToTailAfterContentResize}
          onLayout={tail.pinToTail}
          maintainVisibleContentPosition={mobileNativeChatRowAnchor(props.hasHeader)}
          viewabilityConfig={VIEWABILITY_CONFIG}
          onViewableItemsChanged={onViewableItemsChanged}
          ListHeaderComponent={header ?? undefined}
          ListFooterComponent={footer ?? undefined}
          ListEmptyComponent={emptyStateView ?? undefined}
        />
      </MobileNativeChatPinchZoom>
    </MobileNativeChatRowVisibilityContext>
  )
}
