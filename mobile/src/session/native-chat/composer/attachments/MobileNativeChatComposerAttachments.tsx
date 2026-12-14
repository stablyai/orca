import { useImageRetrying } from './mobile-native-chat-image-retry-cache'
import type { MobileNativeChatImageSource } from '../../visual/mobile-native-chat-image-preview'
import { useMobileComposerImagePreview } from './use-mobile-composer-image-preview'
import type { Translate } from '../../../../i18n/mobile-i18n'
import type { SupportedUiLocale } from '../../../../../../src/shared/i18n/ui-locale'
import { useMobileTranslation, useMobileUiLocale } from '../../../../i18n/use-mobile-translation'
import {
  ActivityIndicator,
  Image,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View
} from 'react-native'
import { FileText, Image as ImageIcon, RotateCw, ImageOff, X } from 'lucide-react-native'
import { concentricRadius, radii, spacing, pressedStyle } from '../../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../../theme/themed-styles'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'
import { formatPreviewByteLength } from '../../../../files/preview/mobile-file-preview-response'
import type { PendingNativeChatImage } from './mobile-native-chat-image-attachment'
import type { PendingNativeChatFile } from './mobile-native-chat-file-attachment'
import { useMobileNativeChatOpenFile } from '../../links/mobile-native-chat-open-file-context'
import { MobileNativeChatRowOverlaysContext } from '../../transcript/message-actions/mobile-native-chat-row-overlays'
import { useContext, useState } from 'react'
import { MobileImageViewer } from '../../../../files/media/presentation/MobileImageViewer'
import { MobileImageViewerActions } from '../../visual/MobileImageViewerActions'
import { chatTextAttachmentName } from '../../../../../../src/shared/native-chat/attachments/native-chat-text-attachment-references'

const THUMB_SIZE = 58
// Items sit 12pt in from the composer box's edge (box padding plus strip padding).
const ITEM_RADIUS = concentricRadius(radii.floating, 12)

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

function ComposerImageThumb({
  image,
  index,
  numbered,
  imageSource,
  onOpen,
  onRemove
}: {
  image: PendingNativeChatImage & { retry?: () => void }
  index: number
  numbered: boolean
  imageSource: MobileNativeChatImageSource | undefined
  onOpen: (uri: string, label: string) => void
  onRemove?: (id: string) => void
}): React.JSX.Element {
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const { uri, loading, onError } = useMobileComposerImagePreview(image, imageSource)
  const label = imageLabel(image.path, t)
  const retrying = useImageRetrying(image.id)

  return (
    <View style={styles.thumb}>
      {image.local ? (
        <Pressable
          style={({ pressed }) => [styles.thumbFallback, pressed && pressedStyle]}
          accessibilityRole="button"
          accessibilityLabel={
            image.local.missing
              ? t('chat.nativeChatVisual.imageUnavailable', 'Image unavailable')
              : t('common.retry', 'Retry')
          }
          accessibilityHint={
            image.local.missing
              ? t('session.writeNotice.reattachFile', 'Remove it and attach it again.')
              : label
          }
          disabled={!image.retry || image.local.missing || retrying}
          accessibilityState={{ busy: retrying }}
          onPress={image.retry}
        >
          {retrying ? (
            <ActivityIndicator size="small" color={colors.textPrimary} />
          ) : image.local.missing ? (
            <ImageOff size={17} color={colors.textSecondary} />
          ) : (
            <RotateCw size={17} color={image.retry ? colors.textPrimary : colors.textMuted} />
          )}
        </Pressable>
      ) : uri ? (
        <Pressable
          style={({ pressed }) => [styles.thumbButton, pressed && pressedStyle]}
          accessibilityRole="button"
          accessibilityLabel={label}
          accessibilityHint={t('chat.nativeChatProse.openImageHint', 'Opens the image full size')}
          onPress={() => onOpen(uri, label)}
        >
          <Image source={{ uri }} style={styles.thumbImage} resizeMode="cover" onError={onError} />
        </Pressable>
      ) : (
        <View style={styles.thumbFallback} accessible accessibilityLabel={label}>
          {loading ? null : <ImageIcon size={17} color={colors.textSecondary} strokeWidth={2} />}
        </View>
      )}
      {image.path || image.local ? null : (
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
          inset={image.local ? 4 : 12}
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
  const styles = useThemedStyles(stylesSheet)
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
        {images.map((image, index) => (
          <ComposerImageThumb
            key={image.id}
            image={image}
            index={index}
            numbered={numbered}
            imageSource={resolvedImageSource}
            onOpen={(uri, label) => openPreview(image.id, uri, label)}
            onRemove={onRemoveImage}
          />
        ))}
        {files.map((file) => (
          <View key={file.id} style={styles.fileCard}>
            <View style={styles.fileIcon}>
              <FileText size={17} color={colors.textSecondary} strokeWidth={2} />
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

type RemoveBadgeProps = { label: string; onPress: () => void; inset?: number }
function RemoveBadge({ label, onPress, inset = 12 }: RemoveBadgeProps) {
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      style={({ pressed }) => [styles.remove, pressed && pressedStyle]}
      onPress={onPress}
      hitSlop={{ top: 12, bottom: inset, left: inset, right: spacing.sm - 5 }}
    >
      <X size={11} color={colors.textPrimary} strokeWidth={3} />
    </Pressable>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  strip: {
    flexGrow: 0,
    marginBottom: 10
  },
  stripContent: {
    gap: spacing.sm,
    // Room for the remove badges, which overhang their item's top-right corner.
    paddingTop: 5,
    paddingLeft: 2,
    paddingRight: 5
  },
  thumb: {
    width: THUMB_SIZE,
    height: THUMB_SIZE,
    borderRadius: ITEM_RADIUS,
    backgroundColor: colors.composerControl
  },
  thumbButton: {
    width: THUMB_SIZE,
    height: THUMB_SIZE,
    borderRadius: ITEM_RADIUS,
    overflow: 'hidden'
  },
  thumbImage: {
    width: '100%',
    height: '100%',
    borderRadius: ITEM_RADIUS
  },
  thumbFallback: {
    width: THUMB_SIZE,
    height: THUMB_SIZE,
    borderRadius: ITEM_RADIUS,
    alignItems: 'center',
    justifyContent: 'center'
  },
  fileCard: {
    height: THUMB_SIZE,
    minWidth: 140,
    maxWidth: 220,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 9,
    paddingLeft: 10,
    paddingRight: spacing.md,
    borderRadius: ITEM_RADIUS,
    backgroundColor: colors.composerControl
  },
  fileIcon: {
    width: 32,
    height: 36,
    borderRadius: concentricRadius(ITEM_RADIUS, 10),
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.bgRaised
  },
  fileText: {
    flexShrink: 1,
    minWidth: 0
  },
  fileName: {
    color: colors.textPrimary,
    fontSize: 13,
    fontWeight: '500'
  },
  fileMeta: {
    color: colors.textMuted,
    fontSize: 11.5,
    marginTop: 1
  },
  uploading: {
    ...StyleSheet.absoluteFill,
    borderRadius: ITEM_RADIUS,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(0, 0, 0, 0.45)'
  },
  number: {
    position: 'absolute',
    left: 4,
    bottom: 4,
    minWidth: 16,
    height: 16,
    paddingHorizontal: 4,
    borderRadius: radii.pill,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(0, 0, 0, 0.6)'
  },
  numberText: {
    color: colors.onAccent,
    fontSize: 10,
    fontWeight: '600',
    fontVariant: ['tabular-nums']
  },
  // Keep most of the badge inside its item for Android touch delivery; strip padding protects the overhang.
  remove: {
    position: 'absolute',
    top: -5,
    right: -5,
    width: 20,
    height: 20,
    borderRadius: radii.pill,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.bgRaised,
    borderWidth: 2,
    borderColor: colors.composerSurface
  }
}))
