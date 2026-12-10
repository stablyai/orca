import { memo, useCallback, useEffect, useMemo, useRef, useState, type ReactElement } from 'react'
import {
  FlatList,
  Platform,
  Text,
  View,
  type NativeScrollEvent,
  type NativeSyntheticEvent
} from 'react-native'
import { themedStyleSheet, useThemedStyles } from '../../../../theme/themed-styles'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import type { MobileNativeChatRowProps } from '../projection/use-mobile-native-chat-row-props'
import { MobileNativeChatMessage } from '../messages/MobileNativeChatMessage'
import { MobileNativeChatOpenSubagentContext } from '../messages/mobile-native-chat-open-subagent'

function MobileNativeChatSubagentSheetRow({
  item,
  fontScale
}: {
  item: MobileNativeChatRowProps
  fontScale: number
}): React.JSX.Element {
  return <MobileNativeChatMessage {...item} fontScale={fontScale} />
}

const MemoSubagentSheetRow = memo(MobileNativeChatSubagentSheetRow)

/** Older-history control shared with the main chat; `onLoadEarlier` is undefined unless a page may be requested now. */
export type MobileNativeChatSubagentSheetHistory = {
  header: ReactElement | null
  onLoadEarlier?: () => void
}

// Newest row sits at offset 0, so the sheet opens on the tail and prepended history never shifts it.
const NEAR_TAIL_PX = 80
const KEEP_TAIL_WHEN_NEAR = { minIndexForVisible: 0, autoscrollToTopThreshold: NEAR_TAIL_PX }
const IS_WEB = Platform.OS === 'web'
// Consecutive pages that add no rows for this child before we stop asking.
const MAX_EMPTY_PAGES = 8

export function MobileNativeChatSubagentSheetList({
  rows,
  fontScale,
  available,
  onOpen,
  history
}: {
  rows: readonly MobileNativeChatRowProps[]
  fontScale: number
  available: ReadonlySet<string>
  onOpen: (agentId: string | null) => void
  history?: MobileNativeChatSubagentSheetHistory
}): React.JSX.Element {
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const openSubagent = useMemo(
    () => ({ open: (agentId: string) => onOpen(agentId), available }),
    [available, onOpen]
  )
  const newestFirst = useMemo(() => rows.toReversed(), [rows])
  const listRef = useRef<FlatList<MobileNativeChatRowProps>>(null)
  const offsetRef = useRef(0)
  const sizeRef = useRef({ height: 0, newest: '' })
  const [pausedAtRows, setPausedAtRows] = useState<number | null>(null)
  // New rows for this child lift the pause by changing the count.
  const paused = pausedAtRows === rows.length
  const pendingRows = useRef<number | null>(null)
  const emptyPages = useRef(0)
  const onLoadEarlier = history?.onLoadEarlier
  const requestPage = useCallback(
    (load: () => void) => {
      pendingRows.current = rows.length
      load()
    },
    [rows.length]
  )
  // A page can land without rows for this child, which fires no new end-reached; ask again until rows grow.
  useEffect(() => {
    const asked = pendingRows.current
    if (asked === null) {
      return
    }
    if (rows.length > asked) {
      pendingRows.current = null
      emptyPages.current = 0
      return
    }
    if (!onLoadEarlier) {
      return
    }
    if (emptyPages.current >= MAX_EMPTY_PAGES) {
      pendingRows.current = null
      const stuckAt = rows.length
      // Deferred so the cap shows on the next frame instead of inside this effect pass.
      queueMicrotask(() => setPausedAtRows(stuckAt))
      return
    }
    emptyPages.current += 1
    requestPage(onLoadEarlier)
  }, [onLoadEarlier, requestPage, rows.length])
  const onScroll = useCallback((e: NativeSyntheticEvent<NativeScrollEvent>) => {
    offsetRef.current = e.nativeEvent.contentOffset.y
  }, [])
  // RN Web lacks maintainVisibleContentPosition: when a new row lands while the reader is up, shift by its height.
  const onContentSizeChange = useCallback(
    (_w: number, height: number) => {
      const prev = sizeRef.current
      const newest = newestFirst[0]?.rowKey ?? ''
      sizeRef.current = { height, newest }
      if (IS_WEB && prev.height > 0 && prev.newest !== newest && offsetRef.current > NEAR_TAIL_PX) {
        listRef.current?.scrollToOffset({
          offset: offsetRef.current + (height - prev.height),
          animated: false
        })
      }
    },
    [newestFirst]
  )
  const renderItem = useCallback(
    ({ item }: { item: MobileNativeChatRowProps }) => (
      <MemoSubagentSheetRow item={item} fontScale={fontScale} />
    ),
    [fontScale]
  )
  const keyExtractor = useCallback((item: MobileNativeChatRowProps) => item.rowKey, [])
  const empty = (
    <View style={styles.empty}>
      <Text style={styles.emptyText}>{t('chat.subagentGroup.noSteps', 'No steps yet')}</Text>
    </View>
  )
  return (
    <MobileNativeChatOpenSubagentContext.Provider value={openSubagent}>
      <FlatList
        ref={listRef}
        testID="subagent-sheet-list"
        inverted
        data={newestFirst}
        extraData={fontScale}
        renderItem={renderItem}
        keyExtractor={keyExtractor}
        contentContainerStyle={styles.listContent}
        initialNumToRender={20}
        windowSize={7}
        maintainVisibleContentPosition={IS_WEB ? undefined : KEEP_TAIL_WHEN_NEAR}
        onScroll={IS_WEB ? onScroll : undefined}
        scrollEventThrottle={16}
        onContentSizeChange={IS_WEB ? onContentSizeChange : undefined}
        ListFooterComponent={paused ? undefined : (history?.header ?? undefined)}
        ListEmptyComponent={history?.header && !paused ? undefined : empty}
        onEndReached={onLoadEarlier && !paused ? () => requestPage(onLoadEarlier) : undefined}
        onEndReachedThreshold={1}
      />
    </MobileNativeChatOpenSubagentContext.Provider>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  empty: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    padding: 24
  },
  emptyText: {
    color: colors.textMuted,
    fontSize: 14,
    textAlign: 'center'
  },
  listContent: {
    paddingHorizontal: 12,
    paddingVertical: 8
  }
}))
