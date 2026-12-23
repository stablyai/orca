import { Info } from 'lucide-react-native'
import { StyleSheet, Text, View } from 'react-native'
import type { BotGroupMessage } from '../../../src/shared/bots/bot-group'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { MobileNativeChatMarkdown } from '../session/native-chat/transcript/message-content/MobileNativeChatMarkdown'
import { MobileNativeChatMessageTime } from '../session/native-chat/transcript/messages/MobileNativeChatMessageTime'
import { radii, spacing, type MobilePalette } from '../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../theme/themed-styles'
import { useMobileColors } from '../theme/use-mobile-color-scheme'

/** Display-only notice posted into a bot group by an authorized local script (#72294). */
export function MobileBotGroupNoticeRow({
  message,
  fontScale
}: {
  message: BotGroupMessage
  fontScale: number
}): React.JSX.Element {
  const t = useMobileTranslation()
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const label =
    (message.author.kind === 'notice' ? message.author.label : undefined) ??
    t('bots.groups.localAutomationLabel', 'Local automation')

  return (
    <View style={styles.wrap}>
      <View style={styles.card}>
        <View style={styles.header}>
          <View style={styles.titleRow}>
            <Info size={13} color={colors.textMuted} strokeWidth={1.8} />
            <Text numberOfLines={1} style={styles.label}>
              {label}
            </Text>
          </View>
          <MobileNativeChatMessageTime timestamp={message.createdAt} fontScale={fontScale} />
        </View>
        <MobileNativeChatMarkdown content={message.text} rangeSelectable textScale={fontScale} />
      </View>
    </View>
  )
}

const stylesSheet = themedStyleSheet((colors: MobilePalette) => ({
  wrap: {
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.md
  },
  card: {
    borderRadius: radii.surface,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.borderSubtle,
    backgroundColor: colors.chatPanel,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    gap: spacing.xs
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.sm
  },
  titleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    flexShrink: 1
  },
  label: {
    fontSize: 12,
    fontWeight: '500',
    color: colors.textMuted,
    flexShrink: 1
  }
}))
