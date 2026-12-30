import type { MobileNativeChatImageSource } from '../../visual/mobile-native-chat-image-preview'
import { isRenderableImageUri } from '../../visual/mobile-native-chat-image-preview'
import { useMobileComposerImagePreview } from './use-mobile-composer-image-preview'
import type { Translate } from '../../../../i18n/mobile-i18n'
import { shouldContainCoverThumbnail } from '../../../../../../src/shared/file-preview/image-thumbnail-fit'
import type { SupportedUiLocale } from '../../../../../../src/shared/i18n/ui-locale'
import { useMobileTranslation, useMobileUiLocale } from '../../../../i18n/use-mobile-translation'
import { ActivityIndicator, Image, Platform, Pressable, ScrollView, Text, View } from 'react-native'
import { Image as ImageIcon, X } from 'lucide-react-native'
import { pressedStyle } from '../../../../theme/mobile-theme'
import { useThemedStyles } from '../../../../theme/themed-styles'
import { composerAttachmentStylesSheet } from './mobile-native-chat-composer-attachment-styles'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'
import {
  mobileAttachmentExtension,
  mobileAttachmentFileKind
} from '../../../../files/attachments/mobile-attachment-file-kind'
import { MobileAttachmentFileIcon } from '../../../../files/attachments/MobileAttachmentFileIcon'
import { formatPreviewByteLength } from '../../../../files/preview/mobile-file-preview-response'
import type { PendingNativeChatImage } from './mobile-native-chat-image-attachment'
import type { PendingNativeChatFile } from './mobile-native-chat-file-attachment'
import { useMobileNativeChatOpenFile } from '../../links/mobile-native-chat-open-file-context'
import { MobileNativeChatRowOverlaysContext } from '../../transcript/message-actions/mobile-native-chat-row-overlays'
import { useContext, useState } from 'react'
import { MobileImageViewer } from '../../../../files/media/presentation/MobileImageViewer'
import { MobileImageViewerActions } from '../../visual/MobileImageViewerActions'
import { chatTextAttachmentName } from '../../../../../../src/shared/native-chat/attachments/native-chat-text-attachment-references'

export { composerAttachmentStylesSheet }

function composerFileMeta(
  file: Pick<PendingNativeChatFile, 'name' | 'mime' | 'byteLength' | 'path' | 'sentBytes'>,
  t: Translate,
  locale: SupportedUiLocale
) {
  const extension = /\.([a-z0-9]{1,8})$/i.exec(file.name)?.[1]
  const subtype = /^[^/]+\/([a-z0-9]{1,8})$/i.exec(file.mime)?.[1]
  const type = (extension ?? subtype ?? t('chat.composerAttachments.file', 'File')).toUpperCase()
  const size = formatPreviewByteLength(file.byteLength, t, locale)
  if (file.path === null && file.sentBytes !== undefined && file.byteLength > 0) {
    return t('chat.composerAttachments.uploadMeta', '{{type}} · {{percent}}% of {{size}}', {
      type,
      size,
      percent: Math.min(100, Math.floor((file.sentBytes / file.byteLength) * 100))
    })
  }
  return t('chat.composerAttachments.fileMeta', '{{type}} · {{size}}', { type, size })
}

function imageLabel(path: string, t: Translate): string {
  return path.split(/[\\/]/).at(-1) || t('chat.composerAttachments.attachedImage', 'Attached image')
}

function imageName(image: PendingNativeChatImage): string {
  return image.upload?.name || image.path.split(/[\\/]/).at(-1) || ''
}

// A video, archive or document has no thumbnail: show it as a named file card, not a bare square.
function isFileCardImage(image: PendingNativeChatImage): boolean {
  if (isRenderableImageUri(image.previewUri)) {
    return false
  }
  return image.upload !== undefined || mobileAttachmentFileKind(imageName(image)) !== 'image'
}

function ComposerImageFileCard({
  image,
  index,
  numbered,
  onRemove
}: {
  image: PendingNativeChatImage
  index: number
  numbered: boolean
  onRemove?: (id: string) => void
}): React.JSX.Element {
  const colors = useMobileColors()
  const styles = useThemedStyles(composerAttachmentStylesSheet)
  const t = useMobileTranslation()
  const locale = useMobileUiLocale()
  const name = imageName(image) || t('chat.composerAttachments.attachedImage', 'Attached image')
  return (
    <View style={styles.fileCard}>
      <View style={styles.fileIcon}>
        <MobileAttachmentFileIcon name={name} size={17} color={colors.textSecondary} />
      </View>
      <View style={styles.fileText}>
        <Text style={styles.fileName} numberOfLines={1}>
          {name}
        </Text>
        <Text style={styles.fileMeta} numberOfLines={1}>
          {image.upload
            ? composerFileMeta({ ...image.upload, path: null }, t, locale)
            : (
                mobileAttachmentExtension(name) ?? t('chat.composerAttachments.file', 'File')
              ).toUpperCase()}
        </Text>
      </View>
      {image.path ? null : (
        <View
          style={styles.uploading}
          pointerEvents="none"
          accessibilityLabel={t('chat.composerAttachments.uploadingImage', 'Uploading image')}
        >
          <ActivityIndicator size="small" color={colors.onAccent} />
        </View>
      )}
      {numbered ? (
        <View style={styles.number} pointerEvents="none">
          <Text style={styles.numberText}>{index + 1}</Text>
        </View>
      ) : null}
      {onRemove ? (
        <RemoveBadge
          label={t('chat.composerAttachments.removeImage', 'Remove image')}
          onPress={() => onRemove(image.id)}
        />
      ) : null}
    </View>
  )
}

function ComposerImageThumb({
  image,
  index,
  numbered,
  imageSource,
  onOpen,
  onRemove
}: {
  image: PendingNativeChatImage
  index: number
  numbered: boolean
  imageSource: MobileNativeChatImageSource | undefined
  onOpen: (uri: string, label: string) => void
  onRemove?: (id: string) => void
}): React.JSX.Element {
  const colors = useMobileColors()
  const styles = useThemedStyles(composerAttachmentStylesSheet)
  const t = useMobileTranslation()
  const { uri, loading, onError } = useMobileComposerImagePreview(image, imageSource)
  const [containedUri, setContainedUri] = useState<string | null>(null)
  const label = imageLabel(image.path, t)
  const fit = containedUri === uri ? 'contain' : 'cover'
  const onSize = (width: number, height: number) =>
    setContainedUri(shouldContainCoverThumbnail(width, height) ? uri : null)

  return (
    <View style={styles.thumb}>
      {uri ? (
        <Pressable
          style={({ pressed }) => [styles.thumbButton, pressed && pressedStyle]}
          accessibilityRole="button"
          accessibilityLabel={label}
          accessibilityHint={t('chat.nativeChatProse.openImageHint', 'Opens the image full size')}
          onPress={() => onOpen(uri, label)}
        >
          {Platform.OS === 'web' ? (
            // React Native Web forwards the load event after decode, when its target can be null.
            <img
              src={uri}
              alt=""
              draggable={false}
              style={{ width: '100%', height: '100%', objectFit: fit, pointerEvents: 'none' }}
              onLoad={({ currentTarget }) =>
                onSize(currentTarget.naturalWidth, currentTarget.naturalHeight)
              }
              onError={onError}
            />
          ) : (
            <Image
              source={{ uri }}
              style={styles.thumbImage}
              resizeMode={fit}
              onLoad={({ nativeEvent: { source } }) =>
                onSize(source?.width ?? 0, source?.height ?? 0)
              }
              onError={onError}
            />
          )}
        </Pressable>
      ) : (
        <View style={styles.thumbFallback} accessible accessibilityLabel={label}>
          {loading ? null : <ImageIcon size={17} color={colors.textSecondary} strokeWidth={2} />}
        </View>
      )}
      {image.path ? null : (
        <View
          style={styles.uploading}
          pointerEvents="none"
          accessibilityLabel={t('chat.composerAttachments.uploadingImage', 'Uploading image')}
        >
          <ActivityIndicator size="small" color={colors.onAccent} />
        </View>
      )}
      {numbered ? (
        <View style={styles.number} pointerEvents="none">
          <Text style={styles.numberText}>{index + 1}</Text>
        </View>
      ) : null}
      {onRemove ? (
        <RemoveBadge
          label={t('chat.composerAttachments.removeImage', 'Remove image')}
          onPress={() => onRemove(image.id)}
        />
      ) : null}
    </View>
  )
}

export function MobileNativeChatComposerAttachments({
  images,
  files,
  imageSource,
  onRemoveImage,
  onRemoveFile,
  numbered = false
}: {
  /** An image with no path yet is still uploading. */
  images: readonly PendingNativeChatImage[]
  files: readonly PendingNativeChatFile[]
  /** Overrides row-overlay context for composers mounted outside MobileNativeChatRowOverlaysHost. */
  imageSource?: MobileNativeChatImageSource
  onRemoveImage?: (id: string) => void
  onRemoveFile?: (id: string) => void
  /** Each image shows its number, the N of the [Image #N] the words name it by. */
  numbered?: boolean
}): React.JSX.Element | null {
  const colors = useMobileColors()
  const styles = useThemedStyles(composerAttachmentStylesSheet)
  const t = useMobileTranslation()
  const locale = useMobileUiLocale()
  const onOpenFile = useMobileNativeChatOpenFile()
  const { openImage, imageSource: contextImageSource } = useContext(
    MobileNativeChatRowOverlaysContext
  )
  const resolvedImageSource = imageSource ?? contextImageSource
  const [localPreview, setLocalPreview] = useState<{
    readonly id: string
    readonly uri: string
    readonly label: string
  } | null>(null)
  const activeLocalPreview =
    !openImage && localPreview !== null && images.some((image) => image.id === localPreview.id)
      ? localPreview
      : null
  if (localPreview !== null && activeLocalPreview === null) {
    setLocalPreview(null)
  }
  if (images.length === 0 && files.length === 0) {
    return null
  }
  const openPreview = (id: string, uri: string, label: string): void => {
    if (openImage) {
      openImage({ uri, label })
    } else {
      setLocalPreview({ id, uri, label })
    }
  }
  const pastedText = t('chat.textAttachmentPreview.pastedText', 'Pasted text')
  return (
    <>
      <ScrollView
        horizontal
        keyboardShouldPersistTaps="always"
        showsHorizontalScrollIndicator={false}
        style={styles.strip}
        contentContainerStyle={styles.stripContent}
      >
        {images.map((image, index) =>
          isFileCardImage(image) ? (
            <ComposerImageFileCard
              key={image.id}
              image={image}
              index={index}
              numbered={numbered}
              onRemove={onRemoveImage}
            />
          ) : (
            <ComposerImageThumb
              key={image.id}
              image={image}
              index={index}
              numbered={numbered}
              imageSource={resolvedImageSource}
              onOpen={(uri, label) => openPreview(image.id, uri, label)}
              onRemove={onRemoveImage}
            />
          )
        )}
        {files.map((file) => (
          <View key={file.id} style={styles.fileCard}>
            <View style={styles.fileIcon}>
              <MobileAttachmentFileIcon
                name={file.name}
                mime={file.mime}
                size={17}
                color={colors.textSecondary}
              />
            </View>
            <Pressable
              style={styles.fileText}
              disabled={!file.path || !onOpenFile}
              accessibilityRole="button"
              onPress={() => file.path && onOpenFile?.(file.path)}
            >
              <Text style={styles.fileName} numberOfLines={1}>
                {chatTextAttachmentName(file.name, pastedText)}
              </Text>
              <Text style={styles.fileMeta} numberOfLines={1}>
                {composerFileMeta(file, t, locale)}
              </Text>
            </Pressable>
            {file.path === null ? (
              <View
                style={styles.uploading}
                accessibilityLabel={t(
                  'chat.composerAttachments.uploadingFile',
                  'Uploading {{name}}',
                  { name: chatTextAttachmentName(file.name, pastedText) }
                )}
              >
                <ActivityIndicator size="small" color={colors.onAccent} />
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
      {activeLocalPreview ? (
        <MobileImageViewer
          uri={activeLocalPreview.uri}
          label={activeLocalPreview.label}
          actions={MobileImageViewerActions}
          onClose={() => setLocalPreview(null)}
        />
      ) : null}
    </>
  )
}

function RemoveBadge({ label, onPress }: { label: string; onPress: () => void }) {
  const colors = useMobileColors()
  const styles = useThemedStyles(composerAttachmentStylesSheet)
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      style={({ pressed }) => [styles.remove, pressed && pressedStyle]}
      onPress={onPress}
      // A 44 pt target around the 20 pt badge.
      hitSlop={12}
    >
      <X size={11} color={colors.textPrimary} strokeWidth={3} />
    </Pressable>
  )
}
