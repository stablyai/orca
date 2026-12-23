import { Pressable, Text, View } from 'react-native'
import { ChevronDown } from 'lucide-react-native'
import { DisclosureChevron } from '../components/list/DisclosureChevron'
import { LIST_LEADING_INSET, LIST_ROW_PADDING } from '../components/list/ListGroup'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { pressedStyle, spacing } from '../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../theme/themed-styles'
import { useMobileColors } from '../theme/use-mobile-color-scheme'
import {
  botChatOlderRunsLabel,
  type BotChatOlderRuns
} from '../../../src/shared/bots/bot-chat-tree-view'

/** The line under a run that folds its automation's older runs, and those runs while it is open. */
export function MobileBotChatOlderRunsFold({
  runs,
  open,
  onOpen,
  children
}: {
  runs: BotChatOlderRuns
  open: boolean
  onOpen: (open: boolean) => void
  children: React.ReactNode
}) {
  const t = useMobileTranslation()
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const label = botChatOlderRunsLabel(t, runs.chats.length)
  const unread = !open && runs.unread
  return (
    <>
      <Pressable
        style={({ pressed }) => [styles.runsLine, pressed && pressedStyle]}
        hitSlop={{ bottom: 4 }}
        accessibilityRole="button"
        aria-expanded={open}
        accessibilityLabel={unread ? `${label}, ${t('bots.chats.unread', 'Unread')}` : label}
        onPress={() => onOpen(!open)}
      >
        <Text style={[styles.runsLabel, unread && styles.runsLabelUnread]}>{label}</Text>
        <DisclosureChevron expanded={open} collapsedDeg={-90} expandedDeg={0}>
          <ChevronDown size={14} color={colors.textMuted} />
        </DisclosureChevron>
      </Pressable>
      {open ? <View style={styles.runs}>{children}</View> : null}
    </>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  runsLine: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    minHeight: 36,
    marginTop: -spacing.sm,
    paddingLeft: LIST_LEADING_INSET,
    paddingRight: LIST_ROW_PADDING
  },
  runsLabel: { fontSize: 13, color: colors.textMuted, flexShrink: 1 },
  runsLabelUnread: { fontWeight: '600', color: colors.textPrimary },
  runs: { paddingLeft: 10, paddingBottom: spacing.sm }
}))
