import { isRenderableImageUri } from '../../visual/mobile-native-chat-image-preview'
import type { Translate } from '../../../../i18n/mobile-i18n'
import type { SupportedUiLocale } from '../../../../../../src/shared/i18n/ui-locale'
import { useMobileTranslation, useMobileUiLocale } from '../../../../i18n/use-mobile-translation'
import { FileText, Image as ImageIcon, X } from 'lucide-react-native'
import { Text } from '../../../../ui/components/Text'
import { Icon } from '../../../../ui/icon'
import {
  ActivityIndicator,
  cn,
  Image,
  Pressable,
  ScrollView,
  View
} from '../../../../ui/primitives'
import { useUiColors } from '../../../../ui/theme/use-ui-colors'
import { formatPreviewByteLength } from '../../../../files/preview/mobile-file-preview-response'
import type { PendingNativeChatImage } from './mobile-native-chat-image-attachment'
import type { PendingNativeChatFile } from './mobile-native-chat-file-attachment'
import { useMobileNativeChatOpenFile } from '../../links/mobile-native-chat-open-file-context'
import { MobileNativeChatRowOverlaysContext } from '../../transcript/message-actions/mobile-native-chat-row-overlays'
import { useContext } from 'react'
import { chatTextAttachmentName } from '../../../../../../src/shared/native-chat/attachments/native-chat-text-attachment-references'

// Items sit 12 pt in from the composer box's 28 corner, so they take its concentric 16.
const ITEM_CLASS = 'h-14 rounded-lg bg-fill'
// A dimmed layer over an item while it uploads, under Paper's overlay.
const UPLOADING_CLASS = 'absolute inset-0 items-center justify-center rounded-lg bg-overlay'

function composerFileMeta(
  file: Pick<PendingNativeChatFile, 'name' | 'mime' | 'byteLength'>,
  t: Translate,
  locale: SupportedUiLocale
) {
  const extension = /\.([a-z0-9]{1,8})$/i.exec(file.name)?.[1]
  const subtype = /^[^/]+\/([a-z0-9]{1,8})$/i.exec(file.mime)?.[1]
  const type = (extension ?? subtype ?? t('chat.composerAttachments.file', 'File')).toUpperCase()
  return t('chat.composerAttachments.fileMeta', '{{type}} · {{size}}', {
    type,
    size: formatPreviewByteLength(file.byteLength, t, locale)
  })
}

function imageLabel(path: string, t: Translate): string {
  return path.split(/[\\/]/).at(-1) || t('chat.composerAttachments.attachedImage', 'Attached image')
}

export function MobileNativeChatComposerAttachments({
  images,
  files,
  onRemoveImage,
  onRemoveFile,
  numbered = false
}: {
  /** An image with no path yet is still uploading. */
  images: readonly PendingNativeChatImage[]
  files: readonly PendingNativeChatFile[]
  onRemoveImage?: (id: string) => void
  onRemoveFile?: (id: string) => void
  /** Each image shows its number, the N of the [Image #N] the words name it by. */
  numbered?: boolean
}): React.JSX.Element | null {
  const colors = useUiColors()
  const t = useMobileTranslation()
  const locale = useMobileUiLocale()
  const onOpenFile = useMobileNativeChatOpenFile()
  const { openImage } = useContext(MobileNativeChatRowOverlaysContext)
  if (images.length === 0 && files.length === 0) {
    return null
  }
  const pastedText = t('chat.textAttachmentPreview.pastedText', 'Pasted text')
  return (
    <ScrollView
      horizontal
      keyboardShouldPersistTaps="always"
      showsHorizontalScrollIndicator={false}
      className="mb-2 grow-0"
      // Room for the remove badges, which overhang their item's top-right corner.
      contentContainerClassName="gap-2 pt-1.5 pr-1.5 pl-0.5"
    >
      {images.map((image, index) => (
        <View key={image.id} className={cn(ITEM_CLASS, 'w-14')}>
          {isRenderableImageUri(image.previewUri) ? (
            <Pressable
              disabled={!openImage}
              accessibilityRole={openImage ? 'button' : 'image'}
              accessibilityLabel={imageLabel(image.path, t)}
              onPress={() =>
                openImage?.({ uri: image.previewUri, label: imageLabel(image.path, t) })
              }
            >
              <Image
                source={{ uri: image.previewUri }}
                className="size-full rounded-lg"
                resizeMode="cover"
              />
            </Pressable>
          ) : (
            <View
              className={FILE_ICON_CLASS}
              accessible
              accessibilityLabel={imageLabel(image.path, t)}
            >
              <Icon icon={ImageIcon} size={20} color={colors.mutedForeground} />
            </View>
          )}
          {image.path ? null : (
            <View
              className={UPLOADING_CLASS}
              accessibilityLabel={t('chat.composerAttachments.uploadingImage', 'Uploading image')}
            >
              <ActivityIndicator size="small" color={colors.brandForeground} />
            </View>
          )}
          {numbered ? (
            <View className="absolute bottom-1 left-1 h-4 min-w-4 items-center justify-center rounded-full bg-overlay px-1">
              <Text variant="caption" weight="semibold" tone="onBrand" className="tabular-nums">
                {index + 1}
              </Text>
            </View>
          ) : null}
          {onRemoveImage ? (
            <RemoveBadge
              label={t('chat.composerAttachments.removeImage', 'Remove image')}
              onPress={() => onRemoveImage(image.id)}
            />
          ) : null}
        </View>
      ))}
      {files.map((file) => (
        <View
          key={file.id}
          className={cn(ITEM_CLASS, 'max-w-55 min-w-35 flex-row items-center gap-2 pr-3 pl-2.5')}
        >
          <View className={FILE_ICON_CLASS}>
            <Icon icon={FileText} size={20} color={colors.mutedForeground} />
          </View>
          <Pressable
            className="min-w-0 shrink"
            disabled={!file.path || !onOpenFile}
            accessibilityRole="button"
            onPress={() => file.path && onOpenFile?.(file.path)}
          >
            <Text variant="footnote" weight="medium" numberOfLines={1}>
              {chatTextAttachmentName(file.name, pastedText)}
            </Text>
            <Text variant="caption" tone="muted" numberOfLines={1} className="mt-px">
              {composerFileMeta(file, t, locale)}
            </Text>
          </Pressable>
          {file.path === null ? (
            <View
              className={UPLOADING_CLASS}
              accessibilityLabel={t(
                'chat.composerAttachments.uploadingFile',
                'Uploading {{name}}',
                { name: chatTextAttachmentName(file.name, pastedText) }
              )}
            >
              <ActivityIndicator size="small" color={colors.brandForeground} />
            </View>
          ) : null}
          {onRemoveFile ? (
            <RemoveBadge
              label={t('chat.composerAttachments.removeFile', 'Remove {{name}}', {
                name: chatTextAttachmentName(file.name, pastedText)
              })}
              onPress={() => onRemoveFile(file.id)}
            />
          ) : null}
        </View>
      ))}
    </ScrollView>
  )
}

function RemoveBadge({ label, onPress }: { label: string; onPress: () => void }) {
  const colors = useUiColors()
  return (
    <Pressable
      accessibilityLabel={label}
      // Mostly inside its item for Android touch delivery; a 44 pt target around the 20 pt badge.
      className="absolute -top-1.5 -right-1.5 size-5 items-center justify-center rounded-full border-2 border-card bg-popover active:opacity-85"
      onPress={onPress}
      hitSlop={12}
    >
      <Icon icon={X} size={16} color={colors.foreground} />
    </Pressable>
  )
}

// A file's mark inside its card: concentric with the card's 16 at the 10 inset.
const FILE_ICON_CLASS = 'h-9 w-8 items-center justify-center rounded-sm bg-card'
