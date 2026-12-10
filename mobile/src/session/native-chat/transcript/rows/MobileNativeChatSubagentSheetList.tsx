import { memo, useCallback, useMemo } from 'react'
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
type SheetRowItem = { props: MobileNativeChatRowProps; fontScale: number }

export function MobileNativeChatSubagentSheetList({
  rows,
  fontScale,
  available,
  onOpen
}: {
  rows: readonly MobileNativeChatRowProps[]
  fontScale: number
  available: ReadonlySet<string>
  onOpen: (agentId: string | null) => void
}): React.JSX.Element {
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const openSubagent = useMemo(
    () => ({ open: (agentId: string) => onOpen(agentId), available }),
    [available, onOpen]
  )
  const renderItem = useCallback(
    ({ item }: { item: SheetRowItem }) => (
      <MemoSubagentSheetRow item={item.props} fontScale={fontScale} />
    ),
    [fontScale]
  )
  const keyExtractor = useCallback((item: SheetRowItem) => item.props.rowKey, [])
  if (rows.length === 0) {
    return (
      <View style={styles.empty}>
        <Text style={styles.emptyText}>{t('chat.subagentGroup.noSteps', 'No steps yet')}</Text>
      </View>
    )
  }
  return (
    <MobileNativeChatOpenSubagentContext.Provider value={openSubagent}>
      <FlatList
        testID="subagent-sheet-list"
        data={rows.map((props) => ({ props, fontScale }))}
        renderItem={renderItem}
        keyExtractor={keyExtractor}
        contentContainerStyle={styles.listContent}
        initialNumToRender={20}
        windowSize={7}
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
