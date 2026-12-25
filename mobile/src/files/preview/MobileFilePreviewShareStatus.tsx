import { ActivityIndicator, StyleSheet, Text, View } from 'react-native'
import { MobileStateButton } from '../../components/feedback/MobileStateView'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { layout, spacing, type } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'

export function MobileFilePreviewShareStatus({
  busy,
  failure,
  cancel,
  onPress,
  savingVideo,
  retrySaveVideo
}: {
  busy: boolean
  failure: { message: string; retryable: boolean } | null
  cancel: () => void
  onPress: () => void
  savingVideo: boolean
  retrySaveVideo: (() => void) | null
}) {
  const t = useMobileTranslation()
  const styles = useThemedStyles(stylesSheet)
  const colors = useMobileColors()
  const message = busy
    ? savingVideo
      ? t('files.filePreviewShare.savingVideo', 'Saving video…')
      : t('files.filePreviewShare.preparing', 'Preparing file to share…')
    : failure?.message
  const showFailure = !busy && failure !== null

  // Mounted while idle so a screen reader hears the status appear, as with the page's toast.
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
              label={
                retrySaveVideo
                  ? t('common.retry', 'Retry')
                  : t('files.filePreviewShare.retry', 'Retry share')
              }
              onPress={retrySaveVideo ?? onPress}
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
