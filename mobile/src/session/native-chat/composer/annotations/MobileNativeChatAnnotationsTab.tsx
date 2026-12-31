import { Pressable, Text, View } from 'react-native'
import { ChevronUp, MessageSquareText } from 'lucide-react-native'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { feedback, spacing, typography } from '../../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../../theme/themed-styles'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'
import { queuedMessageStylesSheet } from '../../input/queued-messages/mobile-native-chat-queued-message-styles'

/** Compact composer-top tray summarizing pending passage annotations with one-tap Send all. */
export function MobileNativeChatAnnotationsTab({
  count,
  canSend,
  onOpenReview,
  onSendAll
}: {
  count: number
  canSend: boolean
  onOpenReview: () => void
  onSendAll: () => void
}): React.JSX.Element | null {
  const colors = useMobileColors()
  const queuedMessageStyles = useThemedStyles(queuedMessageStylesSheet)
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()

  if (count <= 0) {
    return null
  }

  const countLabel =
    count === 1
      ? t('chat.annotations.count_one', '{{count}} annotation', { count })
      : t('chat.annotations.count_other', '{{count}} annotations', { count })
  const sendAllLabel = t('chat.annotations.sendAll', 'Send all')

  return (
    <View
      style={[queuedMessageStyles.box, queuedMessageStyles.composerTab]}
      testID="annotations-tray-tab"
    >
      <View style={styles.row}>
        <Pressable
          testID="annotations-tray-open"
          accessibilityRole="button"
          accessibilityLabel={countLabel}
          accessibilityHint={t(
            'chat.annotations.openReviewHint',
            'Review, edit, or remove saved annotations'
          )}
          onPress={onOpenReview}
          style={({ pressed }) => [styles.summaryButton, pressed && styles.pressed]}
        >
          <MessageSquareText size={14} color={colors.textMuted} strokeWidth={2} />
          <Text style={styles.countText} numberOfLines={1} ellipsizeMode="tail">
            {countLabel}
          </Text>
          <ChevronUp size={14} color={colors.textMuted} strokeWidth={2} />
        </Pressable>
        <Pressable
          testID="annotations-tray-send-all"
          accessibilityRole="button"
          accessibilityLabel={sendAllLabel}
          accessibilityHint={t(
            'chat.annotations.sendAllHint',
            'Sends all saved annotations as one message'
          )}
          accessibilityState={{ disabled: !canSend }}
          disabled={!canSend}
          hitSlop={6}
          onPress={onSendAll}
          style={({ pressed }) => [
            queuedMessageStyles.steerPill,
            styles.sendAllButton,
            !canSend && styles.disabled,
            pressed && styles.sendAllPressed
          ]}
        >
          <Text style={queuedMessageStyles.steerLabel} numberOfLines={1}>
            {sendAllLabel}
          </Text>
        </Pressable>
      </View>
    </View>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  row: {
    minHeight: 44,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    paddingRight: spacing.xs
  },
  summaryButton: {
    flex: 1,
    minWidth: 0,
    minHeight: 44,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingLeft: spacing.md,
    paddingRight: spacing.xs
  },
  countText: {
    color: colors.textPrimary,
    fontSize: typography.metaSize,
    fontWeight: '600',
    fontVariant: ['tabular-nums'],
    flexShrink: 1
  },
  sendAllButton: {
    marginVertical: spacing.xs
  },
  pressed: {
    backgroundColor: colors.translucentFill
  },
  sendAllPressed: {
    opacity: feedback.pressedOpacity
  },
  disabled: {
    opacity: feedback.disabledOpacity
  }
}))
