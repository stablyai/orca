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
import type { MobileNativeChatViewProps } from '../mobile-native-chat-view-props'
import { MobileModPlacement } from '../mods/MobileModPlacedRows'
import { MobileNativeChatPinchZoom } from './viewport/mobile-native-chat-pinch-zoom'
import type { MobileNativeChatRowKeys } from './projection/mobile-native-chat-row-keys'
import { MobileNativeChatPageList } from './viewport/MobileNativeChatPageList'
import { MobileNativeChatLeaveTailContext } from './viewport/mobile-native-chat-leave-tail-context'
import {
  createMobileNativeChatRowVisibilityStore,
  MobileNativeChatRowOnScreenContext,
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
  | 'turnEnds'
  | 'onStepsLeft'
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
  status: MobileNativeChatViewProps['status']
  olderPages: NonNullable<MobileNativeChatViewProps['olderPages']>
  pinchGesture: LegacyComposedGesture
  /** The answer card's state, for the rows that would repeat its question. */
  promptCardState: MobileNativeChatPromptCardState | null
}

export function MobileNativeChatRowList(props: Props): ReactElement {
  return (
    <MobileNativeChatPromptCardStateContext value={props.promptCardState}>
      <MobileNativeChatLeaveTailContext value={props.tail.onRowToggle}>
        <MobileModPlacement
          messages={props.rows}
          ready={props.status === 'ready' && props.olderPages !== 'unavailable'}
          hasOlder={props.hasHeader}
        >
          <MobileNativeChatRows {...props} />
        </MobileModPlacement>
      </MobileNativeChatLeaveTailContext>
    </MobileNativeChatPromptCardStateContext>
  )
}

function MobileNativeChatRows(props: Props): ReactElement {
  const { tail, rowKeys, rows, renderItem, contentContainerStyle, onScroll, footer } = props
  const { header, emptyStateView } = props
  const [visibility] = useState(createMobileNativeChatRowVisibilityStore)
  const [onScreen] = useState(createMobileNativeChatRowVisibilityStore)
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
      onScreen.setVisible(next)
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
    [visibility, onScreen]
  )
  if (Platform.OS === 'web') {
    const { roots, runs, resolveRow, layoutKey, onNearTop, onUnderfilled, itemJump } = props
    const { turnEnds, onStepsLeft } = props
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
            layoutKey,
            turnEnds,
            onStepsLeft
          }}
          {...{ header, footer, emptyStateView, onScroll, onNearTop, onUnderfilled, itemJump }}
        />
      </MobileNativeChatPinchZoom>
    )
  }
  return (
    <MobileNativeChatRowVisibilityContext value={visibility}>
      <MobileNativeChatRowOnScreenContext value={onScreen}>
        <MobileNativeChatPinchZoom gesture={props.pinchGesture}>
          <FlatList
            {...tail.listProps}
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
            onScrollBeginDrag={tail.beginUserScroll}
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
      </MobileNativeChatRowOnScreenContext>
    </MobileNativeChatRowVisibilityContext>
  )
}
