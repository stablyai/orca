import { memo, useCallback, useMemo, type ReactElement } from 'react'
import { FlatList, Text, View } from 'react-native'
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
const KEEP_TAIL_WHEN_NEAR = { minIndexForVisible: 0, autoscrollToTopThreshold: 80 }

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
        testID="subagent-sheet-list"
        inverted
        data={newestFirst}
        extraData={fontScale}
        renderItem={renderItem}
        keyExtractor={keyExtractor}
        contentContainerStyle={styles.listContent}
        initialNumToRender={20}
        windowSize={7}
        maintainVisibleContentPosition={KEEP_TAIL_WHEN_NEAR}
        ListFooterComponent={history?.header ?? undefined}
        ListEmptyComponent={history?.header ? undefined : empty}
        onEndReached={history?.onLoadEarlier}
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
