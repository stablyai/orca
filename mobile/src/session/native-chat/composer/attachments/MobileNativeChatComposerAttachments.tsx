import { isRenderableImageUri } from '../../visual/mobile-native-chat-image-preview'
import type { Translate } from '../../../../i18n/mobile-i18n'
import type { SupportedUiLocale } from '../../../../../../src/shared/i18n/ui-locale'
import { useMobileTranslation, useMobileUiLocale } from '../../../../i18n/use-mobile-translation'
import {
  ActivityIndicator,
  Image,
  Pressable,
  ScrollView,
  type ScrollViewInstance,
  StyleSheet,
  Text,
  View
} from 'react-native'
import { Clock, FileText, Image as ImageIcon, ImageOff, RotateCw, X } from 'lucide-react-native'
import { concentricRadius, radii, spacing, pressedStyle } from '../../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../../theme/themed-styles'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'
import { formatPreviewByteLength } from '../../../../files/preview/mobile-file-preview-response'
import {
  effectivePendingNativeChatImageUploadState,
  type PendingNativeChatImage
} from './mobile-native-chat-image-attachment'
import type { PendingNativeChatFile } from './mobile-native-chat-file-attachment'
import { useMobileNativeChatOpenFile } from '../../links/mobile-native-chat-open-file-context'
import { MobileNativeChatRowOverlaysContext } from '../../transcript/message-actions/mobile-native-chat-row-overlays'
import { useContext, useEffect, useRef, useState } from 'react'
import { MobileCachedImageViewer } from '../../visual/MobileCachedImageViewer'
import { chatTextAttachmentName } from '../../../../../../src/shared/native-chat/attachments/native-chat-text-attachment-references'

const THUMB_SIZE = 58
const REMOVE_HIT_SLOP = { top: 12, bottom: 12, left: 12, right: 3 }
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

export function MobileNativeChatComposerAttachments({
  images,
  files,
  onRemoveImage,
  onRemoveFile,
  onRetryImage,
  onExpiredImage,
  revealImage = null,
  numbered = false
}: {
  /** An image with no path yet is still uploading, waiting for the host, or kept on the phone. */
  images: readonly PendingNativeChatImage[]
  files: readonly PendingNativeChatFile[]
  onRemoveImage?: (id: string) => void
  onRemoveFile?: (id: string) => void
  /** A failed chip's tap uploads it again from its local copy. */
  onRetryImage?: (id: string) => void
  /** An expired chip's tap says why it cannot go; × still removes it. */
  onExpiredImage?: (id: string) => void
  /** Scrolls this chip into view; a new object reveals it again. */
  revealImage?: { readonly id: string } | null
  /** Each image shows its number, the N of the [Image #N] the words name it by. */
  numbered?: boolean
}): React.JSX.Element | null {
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const locale = useMobileUiLocale()
  const onOpenFile = useMobileNativeChatOpenFile()
  const { openImage } = useContext(MobileNativeChatRowOverlaysContext)
  const [localPreviewId, setLocalPreviewId] = useState<string | null>(null)
  const stripRef = useRef<ScrollViewInstance>(null)
  const revealIndex = revealImage ? images.findIndex((image) => image.id === revealImage.id) : -1
  useEffect(() => {
    if (revealIndex >= 0) {
      // Image chips lead the strip at a fixed pitch, so the offset needs no measuring.
      stripRef.current?.scrollTo({ x: revealIndex * (THUMB_SIZE + spacing.sm), animated: true })
    }
  }, [revealImage, revealIndex])
  const localPreviewImage =
    !openImage && localPreviewId !== null
      ? (images.find(
          (image) =>
            image.id === localPreviewId &&
            (isRenderableImageUri(image.previewUri) || image.cacheId !== undefined)
        ) ?? null)
      : null
  if (localPreviewId !== null && localPreviewImage === null) {
    setLocalPreviewId(null)
  }
  if (images.length === 0 && files.length === 0) {
    return null
  }
  const openPreview = (image: PendingNativeChatImage, label: string): void => {
    if (openImage) {
      openImage({
        uri: image.previewUri,
        label,
        ...(image.cacheId ? { cacheId: image.cacheId } : {})
      })
    } else {
      setLocalPreviewId(image.id)
    }
  }
  const pastedText = t('chat.textAttachmentPreview.pastedText', 'Pasted text')
  return (
    <>
      <ScrollView
        ref={stripRef}
        horizontal
        keyboardShouldPersistTaps="always"
        showsHorizontalScrollIndicator={false}
        style={styles.strip}
        contentContainerStyle={styles.stripContent}
      >
        {images.map((image, index) => {
          const label = imageLabel(image.path, t)
          const state = effectivePendingNativeChatImageUploadState(image)
          const broken = state === 'failed' || state === 'missing'
          const stateLabel =
            state === 'failed'
              ? t('chat.composerAttachments.uploadFailed', 'Upload failed')
              : state === 'missing'
                ? t('chat.composerAttachments.imageExpired', 'Image expired')
                : state === 'waiting'
                  ? t('chat.composerAttachments.waitingToUpload', 'Waiting to upload')
                  : state === 'uploading' || !image.path
                    ? t('chat.composerAttachments.uploadingImage', 'Uploading image')
                    : label
          const onPress =
            state === 'failed'
              ? onRetryImage && (() => onRetryImage(image.id))
              : state === 'missing'
                ? onExpiredImage && (() => onExpiredImage(image.id))
                : isRenderableImageUri(image.previewUri) || image.cacheId
                  ? () => openPreview(image, label)
                  : undefined
          const renderable = isRenderableImageUri(image.previewUri)
          const thumb = renderable ? (
            <Image
              source={{ uri: image.previewUri }}
              style={styles.thumbImage}
              resizeMode="cover"
            />
          ) : (
            <ImageIcon size={17} color={colors.textSecondary} strokeWidth={2} />
          )
          const frame = renderable ? styles.thumbButton : [styles.thumbButton, styles.thumbFallback]
          return (
            <View key={image.id} style={styles.thumb}>
              {onPress || broken ? (
                <Pressable
                  style={({ pressed }) => [frame, pressed && pressedStyle]}
                  accessibilityRole="button"
                  accessibilityLabel={stateLabel}
                  accessibilityHint={
                    state === 'failed'
                      ? t('chat.composerAttachments.tapToRetry', 'Tap to retry')
                      : onPress
                        ? t('chat.nativeChatProse.openImageHint', 'Opens the image full size')
                        : undefined
                  }
                  disabled={!onPress}
                  onPress={onPress}
                >
                  {thumb}
                </Pressable>
              ) : (
                <View style={frame} accessible accessibilityLabel={stateLabel}>
                  {thumb}
                </View>
              )}
              {state === 'uploading' ? (
                <View style={styles.uploading} pointerEvents="none">
                  <ActivityIndicator size="small" color={colors.onAccent} />
                </View>
              ) : broken ? (
                <View style={[styles.uploading, styles.brokenEdge]} pointerEvents="none">
                  {state === 'failed' ? (
                    <RotateCw size={17} color={colors.onAccent} strokeWidth={2} />
                  ) : (
                    <ImageOff size={17} color={colors.onAccent} strokeWidth={2} />
                  )}
                </View>
              ) : null}
              {numbered ? (
                <View style={styles.number} pointerEvents="none">
                  <Text style={styles.numberText}>{index + 1}</Text>
                </View>
              ) : null}
              {state === 'waiting' ? (
                <View style={[styles.number, styles.waiting]} pointerEvents="none">
                  <Clock size={10} color={colors.onAccent} strokeWidth={2.5} />
                </View>
              ) : null}
              {onRemoveImage ? (
                <RemoveBadge
                  label={t('chat.composerAttachments.removeImage', 'Remove image')}
                  onPress={() => onRemoveImage(image.id)}
                />
              ) : null}
            </View>
          )
        })}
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
      {localPreviewImage ? (
        <MobileCachedImageViewer
          key={localPreviewImage.cacheId ?? localPreviewImage.previewUri}
          uri={localPreviewImage.previewUri}
          label={imageLabel(localPreviewImage.path, t)}
          {...(localPreviewImage.cacheId ? { cacheId: localPreviewImage.cacheId } : {})}
          onClose={() => setLocalPreviewId(null)}
        />
      ) : null}
    </>
  )
}

function RemoveBadge({ label, onPress }: { label: string; onPress: () => void }) {
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      style={({ pressed }) => [styles.remove, pressed && pressedStyle]}
      onPress={onPress}
      // 44 pt tall around the 20 pt badge. The badge overhangs its chip by 5 pt and the next chip
      // starts 8 pt out, so the right slop stops at 3 pt and never takes that chip's taps.
      hitSlop={REMOVE_HIT_SLOP}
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
  // Opposite the number, so a numbered chip still shows it waits.
  waiting: {
    left: undefined,
    right: 4
  },
  // An expired chip with no thumbnail would sink into a dark composer without an edge.
  brokenEdge: {
    borderWidth: 1,
    borderColor: colors.floatingCardBorder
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
