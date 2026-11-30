import { intlLocaleFor } from '../i18n/ui-intl-locale'
import { Text } from 'react-native'
import { useMobileTranslation, useMobileUiLocale } from '../i18n/use-mobile-translation'
import {
  DownloadProgressBar,
  downloadedMegabytesCaption
} from '../mobile-web-shell/presentation/DownloadProgressBar'
import type { ShellOverlayDownload } from '../mobile-web-shell/presentation/shell-overlay-load'
import { typography } from '../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../theme/themed-styles'
import { useMobileColors } from '../theme/use-mobile-color-scheme'

export function NewWorkspaceLoadProgress({
  download,
  onBackdrop = false
}: {
  download: ShellOverlayDownload
  onBackdrop?: boolean
}) {
  const t = useMobileTranslation()
  const locale = intlLocaleFor(useMobileUiLocale())
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  return (
    <>
      <DownloadProgressBar
        feed={download.feed}
        receivedBytes={download.receivedBytes}
        totalBytes={download.totalBytes}
        accessibilityLabel={t('newWorkspace.loadingDrawer.downloading', 'Downloading')}
        color={onBackdrop ? colors.onAccent : undefined}
        trackColor={onBackdrop ? colors.textMuted : undefined}
      />
      <Text style={[styles.caption, onBackdrop && { color: colors.onAccent }]}>
        {t('newWorkspace.loadingDrawer.downloadProgress', 'Downloading… {{progress}}', {
          progress: downloadedMegabytesCaption(
            download.receivedBytes,
            download.totalBytes,
            t,
            locale
          )
        })}
      </Text>
    </>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  caption: {
    fontSize: typography.metaSize,
    color: colors.textSecondary,
    fontVariant: ['tabular-nums']
  }
}))
