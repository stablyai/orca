import { memo, useCallback, useMemo } from 'react'
import { FlatList, Modal, Pressable, Text, View } from 'react-native'
import { ChevronLeft, X } from 'lucide-react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { pressedStyle, typography } from '../../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../../theme/themed-styles'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import type { MobileNativeChatRowProps } from '../projection/use-mobile-native-chat-row-props'
import { MobileNativeChatMessage } from '../messages/MobileNativeChatMessage'
import { MobileNativeChatOpenSubagentContext } from '../messages/mobile-native-chat-open-subagent'
import type {
  NativeChatMessage,
  NativeChatSubagentEntry
} from '../../../../../../src/shared/native-chat/native-chat-types'
import { scaledType } from '../messages/mobile-native-chat-message-styles'
import { mobileNativeChatSubagentSheetProps } from './mobile-native-chat-subagent-sheet-props'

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

export function MobileNativeChatSubagentSheet({
  title,
  subtitle,
  messages: sheetMessages,
  fontScale,
  entry,
  chain,
  entries,
  available,
  onClose,
  onOpen
}: {
  title: string
  subtitle?: string
  messages: readonly NativeChatMessage[]
  fontScale: number
  entry?: NativeChatSubagentEntry
  chain: readonly string[]
  entries: ReadonlyMap<string, NativeChatSubagentEntry>
  /** Ids whose rows this chat holds, so nested groups in the sheet stay tappable. */
  available: ReadonlySet<string>
  onClose: () => void
  onOpen: (agentId: string | null) => void
}): React.JSX.Element {
  const rows = useMemo(() => mobileNativeChatSubagentSheetProps(sheetMessages), [sheetMessages])
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const insets = useSafeAreaInsets()
  const parentId = chain.length > 1 ? chain[chain.length - 2]! : null
  const parentEntry = parentId ? entries.get(parentId) : undefined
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
  const meta = entry ? [entry.agentType, entry.model].filter(Boolean).join(' · ') : ''
  return (
    <Modal visible animationType="slide" presentationStyle="fullScreen" onRequestClose={onClose}>
      <View
        style={[
          styles.sheet,
          {
            paddingTop: insets.top,
            paddingRight: insets.right,
            paddingBottom: insets.bottom,
            paddingLeft: insets.left
          }
        ]}
      >
        <View style={styles.header}>
          <Pressable
            onPress={onClose}
            accessibilityRole="button"
            accessibilityLabel={t('common.close', 'Close')}
            hitSlop={8}
            style={({ pressed }) => [styles.headerButton, pressed && pressedStyle]}
          >
            <ChevronLeft size={22} color={colors.textPrimary} strokeWidth={2.2} />
          </Pressable>
          <View style={styles.headerTitles}>
            <Text style={styles.title} numberOfLines={1}>
              {title}
            </Text>
            {subtitle ? (
              <Text
                style={[styles.subtitle, scaledType(typography.metaSize, fontScale, 4)]}
                numberOfLines={1}
              >
                {subtitle}
              </Text>
            ) : null}
          </View>
          <Pressable
            onPress={onClose}
            accessibilityRole="button"
            accessibilityLabel={t('common.close', 'Close')}
            hitSlop={8}
            style={({ pressed }) => [styles.headerButton, pressed && pressedStyle]}
          >
            <X size={18} color={colors.textSecondary} strokeWidth={2.2} />
          </Pressable>
        </View>
        {parentId ? (
          <Pressable
            testID="subagent-parent"
            accessibilityRole="button"
            accessibilityLabel={t('chat.subagentGroup.backToParent', 'Back to {{name}}', {
              name: parentEntry?.label ?? t('chat.subagentGroup.unnamed', 'Subagent')
            })}
            onPress={() => onOpen(parentId)}
            style={({ pressed }) => [styles.parentLink, pressed && pressedStyle]}
          >
            <ChevronLeft size={16} color={colors.textSecondary} strokeWidth={2.2} />
            <Text style={styles.parentText} numberOfLines={1}>
              {parentEntry?.label ?? t('chat.subagentGroup.unnamed', 'Subagent')}
            </Text>
          </Pressable>
        ) : null}
        {meta ? (
          <Text style={[styles.meta, scaledType(typography.metaSize, fontScale, 4)]}>{meta}</Text>
        ) : null}
        {rows.length === 0 ? (
          <View style={styles.empty}>
            <Text style={styles.emptyText}>{t('chat.subagentGroup.noSteps', 'No steps yet')}</Text>
          </View>
        ) : (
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
        )}
      </View>
    </Modal>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  sheet: {
    flex: 1,
    backgroundColor: colors.chatCanvas
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 4,
    paddingVertical: 6,
    borderBottomWidth: 1,
    borderBottomColor: colors.borderSubtle
  },
  headerButton: {
    width: 36,
    height: 36,
    alignItems: 'center',
    justifyContent: 'center'
  },
  headerTitles: {
    flex: 1,
    minWidth: 0
  },
  title: {
    color: colors.textPrimary,
    fontSize: 16,
    fontWeight: '600'
  },
  subtitle: {
    color: colors.textMuted
  },
  parentLink: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 2,
    paddingHorizontal: 12,
    paddingVertical: 8
  },
  parentText: {
    color: colors.textSecondary,
    fontSize: 13
  },
  meta: {
    paddingHorizontal: 16,
    paddingBottom: 4,
    color: colors.textMuted
  },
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
