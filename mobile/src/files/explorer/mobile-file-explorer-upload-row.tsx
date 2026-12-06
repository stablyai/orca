import { File, RotateCw, X } from 'lucide-react-native'
import { useMobileTranslation, useMobileUiLocale } from '../../i18n/use-mobile-translation'
import { intlLocaleFor } from '../../i18n/ui-intl-locale'
import { downloadedMegabytesCaption } from '../../mobile-web-shell/presentation/DownloadProgressBar'
import { IconButton } from '../../ui/components/IconButton'
import { Text } from '../../ui/components/Text'
import { MotionSurface, Pressable, View } from '../../ui/primitives'
import { pressFillStyle } from '../../ui/press'
import { useUiColors } from '../../ui/theme/use-ui-colors'
import { ExplorerRowTile } from './mobile-file-explorer-row-parts'
import {
  dismissUpload,
  retryUpload,
  setClashPromptClosed
} from './mobile-file-explorer-upload-queue'
import type { UploadNode } from './mobile-file-explorer-upload-rows'
import { useUploadProgress } from './mobile-file-explorer-upload-progress'

// The host's own refusals read as sentences; its codes (staged_save_limit) don't.
function failureText(error: string | undefined, fallback: string): string {
  return error && !/^[a-z_]+$/.test(error) ? error : fallback
}

/**
 * A failed row retries on tap and a clash reopens its sheet; anything not mid-transfer can be let go.
 * The × sits beside the row's button, not inside it, so VoiceOver reaches both.
 */
export function MobileFileExplorerUploadRow({
  item,
  paddingLeft
}: {
  item: UploadNode
  paddingLeft: number
}) {
  const colors = useUiColors()
  const t = useMobileTranslation()
  const locale = intlLocaleFor(useMobileUiLocale())
  const { upload } = item
  const sent = useUploadProgress(upload.id)
  const failed = upload.status === 'failed'
  // No answer to the commit: the file may be there, so the row only asks the user to look.
  const unconfirmed = upload.status === 'unconfirmed'
  const actionable = failed || upload.status === 'clash'
  // Anything not mid-transfer can be let go; an upload in flight finishes or fails first.
  const dismissable = upload.status !== 'uploading'
  const detail =
    upload.status === 'uploading'
      ? downloadedMegabytesCaption(sent, upload.byteLength, t, locale)
      : upload.status === 'offline'
        ? t('files.fileExplorerUpload.waitingForConnection', 'Waiting for connection')
        : upload.status === 'clash'
          ? t('files.fileExplorerUpload.nameTaken', 'Name taken · Tap to choose')
          : unconfirmed
            ? t(
                'files.fileExplorerUpload.unconfirmed',
                "Couldn't confirm the upload. Check the folder."
              )
            : failed
              ? t('files.fileExplorerUpload.failed', '{{reason}} · Tap to retry', {
                  reason: failureText(
                    upload.error,
                    t('files.fileExplorerUpload.failedReason', 'Upload failed')
                  )
                })
              : t('files.fileExplorerUpload.waiting', 'Waiting')
  const fraction = upload.byteLength > 0 ? sent / upload.byteLength : 0

  const problem = failed || unconfirmed
  return (
    <View className="flex-row items-center gap-3 pr-4" style={{ paddingLeft }}>
      <Pressable
        className="min-w-0 flex-1 self-stretch"
        disabled={!actionable}
        onPress={() => (failed ? retryUpload(upload.id) : setClashPromptClosed([upload.id], false))}
        accessibilityRole="button"
        accessibilityState={{ disabled: !actionable }}
        accessibilityLabel={`${upload.name}, ${detail}`}
      >
        {({ pressed }) => (
          <MotionSurface
            className="min-h-11 flex-row items-center gap-3 py-3"
            style={pressFillStyle(pressed && actionable, colors.fillPressed)}
          >
            <ExplorerRowTile icon={failed ? RotateCw : File} colors={colors} />
            <View className="min-w-0 flex-1">
              <Text variant="headline" numberOfLines={1}>
                {upload.name}
              </Text>
              <View className="flex-row items-center gap-2">
                {upload.status === 'uploading' ? (
                  <View
                    className="h-1 flex-1 overflow-hidden rounded-full bg-fill"
                    accessibilityRole="progressbar"
                    accessibilityValue={{ min: 0, max: upload.byteLength, now: sent }}
                  >
                    <View
                      className="h-1 rounded-full bg-brand"
                      style={{ width: `${Math.round(fraction * 100)}%` }}
                    />
                  </View>
                ) : null}
                {/* A reason can be long; two lines keep "Tap to retry" in view. */}
                <Text
                  variant="subhead"
                  tone={problem ? 'danger' : 'muted'}
                  className={problem ? 'max-w-full shrink' : 'max-w-full shrink-0'}
                  numberOfLines={problem ? 2 : 1}
                  // The page announces a change of state (waiting, failed) as it happens.
                  accessibilityLiveRegion="polite"
                >
                  {detail}
                </Text>
              </View>
            </View>
          </MotionSurface>
        )}
      </Pressable>
      {dismissable ? (
        // Pulled out by the 44 box's inset, so the ✕ ends on the disclosure slot's edge.
        <IconButton
          icon={X}
          className="-mr-2.5"
          onPress={() => dismissUpload(upload.id)}
          accessibilityLabel={t('files.fileExplorerUpload.dismiss', "Don't upload {{name}}", {
            name: upload.name
          })}
        />
      ) : null}
    </View>
  )
}
