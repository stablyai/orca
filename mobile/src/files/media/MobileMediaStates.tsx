import { View } from '../../ui/primitives'
import { Spinner } from '../../ui/components/Progress'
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

/** The spinner and what's loading, with a determinate bar under it once the size is known. */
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
  const percent = total > 0 ? Math.min(100, Math.round((bytes / total) * 100)) : 0
  return (
    <View className="flex-1 items-center justify-center gap-3 px-6">
      <Spinner
        label={
          total
            ? t('files.fileMediaPreview.downloading', 'Downloading {{bytes}} of {{total}}', {
                bytes: formatPreviewByteLength(bytes, t, locale),
                total: formatPreviewByteLength(total, t, locale)
              })
            : loadingLabel
        }
      />
      {total > 0 ? (
        <View className="h-1 w-45 overflow-hidden rounded-full bg-fill">
          <View className="h-1 rounded-full bg-brand" style={{ width: `${percent}%` }} />
        </View>
      ) : null}
    </View>
  )
}
