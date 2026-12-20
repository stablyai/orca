import { Info } from 'lucide-react-native'
import { StyleSheet, Text, View } from 'react-native'
import type { SilentChatNotice } from '../../../../../../src/shared/native-chat/transcript/notices/silent-chat-notice'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { radii, spacing, type MobilePalette } from '../../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../../theme/themed-styles'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'
import { MobileNativeChatMarkdown } from '../message-content/MobileNativeChatMarkdown'

export function MobileNativeChatSilentNoticeRow({
  notice,
  fontScale,
  onLongPress
}: {
  notice: SilentChatNotice
  fontScale: number
  onLongPress?: () => void
}): React.JSX.Element {
  const t = useMobileTranslation()
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const roleCaption =
    notice.role === 'user'
      ? t('chat.silentNotice.externalUser', 'External notice · User')
      : notice.role === 'bot'
        ? t('chat.silentNotice.externalBot', 'External notice · Bot')
        : t('chat.silentNotice.note', 'Notice')
  const badge = notice.label ? `${notice.label} · ${roleCaption}` : roleCaption
  const isUserVisual = notice.role === 'user'

  return (
    <View style={[styles.wrap, isUserVisual && styles.userWrap]}>
      <View style={[styles.card, isUserVisual && styles.userCard]}>
        <View style={styles.header}>
          <Info size={13} color={colors.textMuted} strokeWidth={1.8} />
          <Text numberOfLines={1} style={styles.badge}>
            {badge}
          </Text>
        </View>
        <MobileNativeChatMarkdown
          content={notice.markdown}
          rangeSelectable
          textScale={fontScale}
          onLongPress={onLongPress}
        />
      </View>
    </View>
  )
}

const stylesSheet = themedStyleSheet((colors: MobilePalette) => ({
  wrap: {
    width: '100%',
    paddingVertical: spacing.xs
  },
  userWrap: {
    alignItems: 'flex-end'
  },
  card: {
    width: '100%',
    borderRadius: radii.surface,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.borderSubtle,
    backgroundColor: colors.chatPanel,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    gap: spacing.xs
  },
  userCard: {
    width: 'auto',
    maxWidth: '88%'
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs
  },
  badge: {
    fontSize: 11,
    color: colors.textMuted,
    flexShrink: 1
  }
}))
