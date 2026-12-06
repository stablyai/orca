import { View } from '../../ui/primitives'
import { ProgressBar } from '../../ui/components/Progress'
import { Text } from '../../ui/components/Text'
import { useMobileTranslation, useMobileUiLocale } from '../../i18n/use-mobile-translation'
import { formatPreviewByteLength } from '../preview/mobile-file-preview-response'

/** A preview that can't show its file says why, centred where the file would be. */
export function MobileMediaMessage({ text }: { text: string }) {
  return (
    <View className="flex-1 items-center justify-center px-8">
      <Text variant="subhead" tone="muted" className="text-center">
        {text}
      </Text>
    </View>
  )
}

/** The bar from the first byte, so it never swaps in for a spinner mid-download. */
export function MobileMediaDownloadProgress({
  bytes,
  total,
  loadingLabel
}: {
  bytes: number
  total: number
  /** Shown until the size is known. */
  loadingLabel: string
}) {
  const t = useMobileTranslation()
  const locale = useMobileUiLocale()
  return (
    <View className="flex-1 justify-center px-4">
      <ProgressBar
        value={total > 0 ? bytes / total : 0}
        label={
          total
            ? t('files.fileMediaPreview.downloading', 'Downloading {{bytes}} of {{total}}', {
                bytes: formatPreviewByteLength(bytes, t, locale),
                total: formatPreviewByteLength(total, t, locale)
              })
            : loadingLabel
        }
      />
    </View>
  )
}
