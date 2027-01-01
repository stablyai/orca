import { Text, View } from 'react-native'
import { useMobileTranslation, useMobileUiLocale } from '../../i18n/use-mobile-translation'
import { useThemedStyles } from '../../theme/themed-styles'
import { formatPreviewByteLength } from '../preview/mobile-file-preview-response'
import { filePreviewStylesSheet } from '../preview/mobile-file-preview-styles'
import { WaitSpinner } from '../../components/feedback/WaitSpinner'

/** A centred spinner, with how much has arrived once the size is known. */
export function MobileMediaDownloadProgress({
  bytes,
  total,
  loadingLabel
}: {
  bytes: number
  total: number
  loadingLabel: string
}) {
  const styles = useThemedStyles(filePreviewStylesSheet)
  const t = useMobileTranslation()
  const locale = useMobileUiLocale()
  const progressPercent = total > 0 ? Math.min(100, Math.round((bytes / total) * 100)) : 0
  return (
    <WaitSpinner style={styles.state}>
      <Text style={styles.stateText}>
        {total
          ? t('files.fileMediaPreview.downloading', 'Downloading {{bytes}} of {{total}}', {
              bytes: formatPreviewByteLength(bytes, t, locale),
              total: formatPreviewByteLength(total, t, locale)
            })
          : loadingLabel}
      </Text>
      {total > 0 ? (
        <View style={styles.progressTrack}>
          <View style={[styles.progressFill, { width: `${progressPercent}%` }]} />
        </View>
      ) : null}
    </WaitSpinner>
  )
}
