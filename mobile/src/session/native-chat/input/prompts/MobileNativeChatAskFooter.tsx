import { Text, View } from 'react-native'
import { MobilePendingButton } from '../../../../components/controls/MobilePendingButton'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'
import { useThemedStyles } from '../../../../theme/themed-styles'
import { mobileNativeChatAskStylesSheet } from './MobileNativeChatAsk.styles'

export function MobileNativeChatAskFooter({
  cancelLabel,
  onCancel,
  onCollapse,
  cancelBusy,
  confirmBusy,
  sending,
  submitting,
  notice,
  index,
  total,
  confirmLabel,
  confirmBlocked,
  onConfirm
}: {
  cancelLabel?: string
  onCancel?: () => void
  onCollapse?: () => void
  cancelBusy: boolean
  confirmBusy: boolean
  sending: boolean
  submitting: boolean
  notice?: string | null
  index: number
  total: number
  confirmLabel: 'submit' | 'next' | 'skip'
  confirmBlocked: boolean
  onConfirm: () => void
}) {
  const styles = useThemedStyles(mobileNativeChatAskStylesSheet)
  const colors = useMobileColors()
  const t = useMobileTranslation()
  const isLast = index === total - 1
  const skips = confirmLabel === 'skip' && !isLast
  return (
    <View style={styles.footer}>
      {onCancel || onCollapse ? (
        <MobilePendingButton
          label={
            cancelLabel ??
            (onCancel ? t('common.cancel', 'Cancel') : t('chat.ask.notNow', 'Not now'))
          }
          pending={cancelBusy}
          disabled={sending}
          onPress={() => (onCancel ?? onCollapse)?.()}
          hitSlop={8}
          style={styles.cancel}
          labelStyle={styles.cancelText}
          spinnerColor={colors.textPrimary}
        />
      ) : null}
      {notice ? (
        <Text style={styles.notice} accessibilityRole="alert">
          {notice}
        </Text>
      ) : total > 1 ? (
        <Text style={styles.progress}>
          {index + 1}/{total}
        </Text>
      ) : null}
      <MobilePendingButton
        label={
          confirmLabel === 'submit' || (confirmLabel === 'skip' && isLast)
            ? t('chat.ask.send', 'Send')
            : confirmLabel === 'next'
              ? t('chat.ask.next', 'Next')
              : t('chat.ask.skip', 'Skip')
        }
        pending={confirmBusy}
        disabled={submitting || confirmBlocked || (confirmLabel === 'skip' && isLast)}
        onPress={onConfirm}
        style={[
          styles.next,
          !(onCancel || onCollapse) && styles.confirm,
          skips && styles.nextSkip,
          (confirmBlocked || (confirmLabel === 'skip' && isLast)) && styles.nextBlocked
        ]}
        labelStyle={[styles.nextText, skips && styles.nextSkipText]}
        spinnerColor={skips ? colors.textPrimary : colors.bgBase}
      />
    </View>
  )
}
