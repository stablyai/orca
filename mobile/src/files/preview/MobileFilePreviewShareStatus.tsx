import { useEffect, useRef } from 'react'
import {
  AccessibilityInfo,
  ActivityIndicator,
  Platform,
  StyleSheet,
  Text,
  View
} from 'react-native'
import { MobileStateButton } from '../../components/feedback/MobileStateView'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { useAccessibilityAnnouncer } from '../../platform/accessibility/accessibility-announcer'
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
  const announce = useAccessibilityAnnouncer()
  const message = busy
    ? t('files.filePreviewShare.preparing', 'Preparing file to share…')
    : failure?.message
  const showFailure = !busy && failure !== null
  const previousMessage = useRef<string | undefined>(undefined)
  useEffect(() => {
    if (message && message !== previousMessage.current) {
      if (Platform.OS === 'web') {
        void announce(message)
      } else if (Platform.OS === 'ios') {
        AccessibilityInfo.announceForAccessibilityWithOptions(message, { queue: true })
      }
    }
    previousMessage.current = message
  }, [announce, message])

  return (
    <View accessibilityLiveRegion="polite">
      {message ? (
        <View
          style={[styles.row, showFailure && styles.failureRow]}
          testID="file-preview-share-status"
        >
          {busy ? <ActivityIndicator size="small" color={colors.textSecondary} /> : null}
          <Text style={[styles.message, showFailure && styles.error]}>{message}</Text>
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
    backgroundColor: colors.bgPanel,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.borderSubtle
  },
  failureRow: { borderBottomColor: colors.statusRed },
  message: { flex: 1, ...type.footnote, color: colors.textSecondary },
  error: { color: colors.statusRed }
}))
