import { useEffect, useRef } from 'react'
import { AccessibilityInfo, ActivityIndicator, Platform, Text, View } from 'react-native'
import { MobileStateButton } from '../../components/feedback/MobileStateView'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { layout, spacing, type } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'

export function MobileFilePreviewShareStatus({
  busy,
  failure,
  cancel,
  onPress
}: {
  busy: boolean
  failure: { message: string; retryable: boolean } | null
  cancel: () => void
  onPress: () => void
}) {
  const t = useMobileTranslation()
  const styles = useThemedStyles(stylesSheet)
  const colors = useMobileColors()
  const message = busy
    ? t('files.filePreviewShare.preparing', 'Preparing file to share…')
    : failure?.message
  const previousMessage = useRef<string | undefined>(undefined)
  useEffect(() => {
    if (Platform.OS === 'ios' && message && message !== previousMessage.current) {
      AccessibilityInfo.announceForAccessibilityWithOptions(message, { queue: true })
    }
    previousMessage.current = message
  }, [message])

  return (
    <View accessibilityLiveRegion="polite">
      {message ? (
        <View style={styles.row} testID="file-preview-share-status">
          {busy ? <ActivityIndicator size="small" color={colors.textSecondary} /> : null}
          <Text style={[styles.message, failure && styles.error]}>{message}</Text>
          {busy ? (
            <MobileStateButton inRow label={t('common.cancel', 'Cancel')} onPress={cancel} />
          ) : failure?.retryable ? (
            <MobileStateButton
              inRow
              label={t('files.filePreviewShare.retry', 'Retry share')}
              onPress={onPress}
            />
          ) : null}
        </View>
      ) : null}
    </View>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingHorizontal: layout.screenInset,
    paddingVertical: spacing.sm,
    backgroundColor: colors.bgPanel
  },
  message: { flex: 1, ...type.footnote, color: colors.textSecondary },
  error: { color: colors.statusRed }
}))
