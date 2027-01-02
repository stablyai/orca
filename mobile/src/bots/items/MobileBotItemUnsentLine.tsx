// Under a comment that wasn't sent: why and Retry as one button, which stays in place while it retries,
// then Discard. One that may have arrived has only Discard: sent again, it could show twice.
import { useEffect, useState } from 'react'
import { Pressable, Text, View } from 'react-native'
import { CircleAlert } from 'lucide-react-native'
import {
  createBotItemSendingCueHook,
  type BotItemPendingCommentNotice
} from '#shared/bots/items/bot-item-pending-comment-row'
import { ReadFirst } from '../../components/bottom-drawer/ReadFirst'
import { LoadingSpinner } from '../../components/feedback/LoadingSpinner'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { feedback, pressedStyle, spacing, type } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'

const ICON = 14

export function MobileBotItemUnsentLine({
  notice,
  onRetry,
  onDiscard
}: {
  /** `sending` here is a retry; a first send has nothing to keep in place. */
  notice: Extract<BotItemPendingCommentNotice, { kind: 'failure' | 'sending' }>
  onRetry?: () => void
  onDiscard?: () => void
}) {
  const t = useMobileTranslation()
  const styles = useThemedStyles(stylesSheet)
  const retrying = notice.kind === 'sending'
  return (
    // A failed retry brings Discard back, so a second tap meant for Retry has to wait again.
    <ReadFirst key={notice.kind} style={styles.line} accessibilityLiveRegion="polite">
      {retrying || notice.canRetry ? (
        <Pressable
          onPress={onRetry}
          disabled={retrying}
          accessibilityRole="button"
          accessibilityState={{ disabled: retrying, busy: retrying }}
          hitSlop={8}
          style={({ pressed }) => [styles.words, pressed && pressedStyle]}
        >
          {retrying ? (
            <RetryingWords key={notice.showAt} showAt={notice.showAt} />
          ) : (
            <NotSentWords />
          )}
        </Pressable>
      ) : (
        <View style={styles.words}>
          <FailedIcon />
          <Text style={styles.text}>
            {t('bots.items.activity.mayHaveArrived', 'May have arrived.')}
          </Text>
        </View>
      )}
      {retrying ? null : (
        <Pressable
          onPress={onDiscard}
          accessibilityRole="button"
          hitSlop={8}
          style={({ pressed }) => pressed && pressedStyle}
        >
          <Text style={styles.text}>{t('bots.items.activity.discard', 'Discard')}</Text>
        </Pressable>
      )}
    </ReadFirst>
  )
}

function FailedIcon() {
  return <CircleAlert size={ICON} color={useMobileColors().statusRed} />
}

function NotSentWords({ dim = false }: { dim?: boolean }) {
  const t = useMobileTranslation()
  const styles = useThemedStyles(stylesSheet)
  return (
    <View style={[styles.words, dim && styles.dim]}>
      <FailedIcon />
      <Text style={styles.text}>{t('bots.items.activity.notSent', 'Not sent')}</Text>
      <Text style={styles.retry}>{t('bots.items.activity.retry', 'Retry')}</Text>
    </View>
  )
}

const useRetryCue = createBotItemSendingCueHook({ useEffect, useState })

function RetryingWords({ showAt }: { showAt: number }) {
  const t = useMobileTranslation()
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  return useRetryCue(showAt) ? (
    <>
      <LoadingSpinner size={ICON} color={colors.textMuted} />
      <Text style={styles.text}>{t('bots.items.ask.sending', 'Sending…')}</Text>
    </>
  ) : (
    <NotSentWords dim />
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  // A finger's height without the card growing by it: the slack goes into the body's gap and padding.
  line: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.lg,
    minHeight: 32,
    marginTop: -spacing.xs,
    marginBottom: -spacing.sm
  },
  words: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xsm,
    minHeight: 32,
    flexShrink: 1
  },
  text: { ...type.footnote, flexShrink: 1, color: colors.textMuted },
  retry: {
    ...type.footnote,
    marginLeft: spacing.xs,
    fontWeight: '500',
    color: colors.accentBlue
  },
  dim: { opacity: feedback.disabledOpacity }
}))
