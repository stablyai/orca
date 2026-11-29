import { useContext, useMemo } from 'react'
import { mobileNativeChatImageReference } from '../../visual/mobile-native-chat-image-preview'
import { MobileNativeChatImageThumbnail } from '../../visual/MobileNativeChatImageThumbnail'
import { useMobileNativeChatHostImages } from '../../visual/use-mobile-native-chat-host-images'
import { MobileNativeChatRowOverlaysContext } from '../../transcript/message-actions/mobile-native-chat-row-overlays'
import { nativeChatImageThumbnailSize } from '../../preferences/native-chat-text-settings'
import type { Translate } from '../../../../i18n/mobile-i18n'
import type { SupportedUiLocale } from '../../../../../../src/shared/i18n/ui-locale'
import { useMobileTranslation, useMobileUiLocale } from '../../../../i18n/use-mobile-translation'
import {
  ActivityIndicator,
  Keyboard,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View
} from 'react-native'
import { FileText, X } from 'lucide-react-native'
import { concentricRadius, radii, spacing, pressedStyle } from '../../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../../theme/themed-styles'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'
import { formatPreviewByteLength } from '../../../../files/preview/mobile-file-preview-response'
import type { PendingNativeChatImage } from './mobile-native-chat-image-attachment'
import type { PendingNativeChatFile } from './mobile-native-chat-file-attachment'
import { useMobileNativeChatOpenFile } from '../../links/mobile-native-chat-open-file-context'
import { chatTextAttachmentName } from '../../../../../../src/shared/native-chat/attachments/native-chat-text-attachment-references'

const FILE_CARD_HEIGHT = 58
const REMOVE_TARGET_SIZE = 44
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

export function MobileNativeChatComposerAttachments({
  images,
  files,
  fontScale,
  onRemoveImage,
  onRemoveFile,
  numbered = false
}: {
  /** An image with no path yet is still uploading. */
  images: readonly PendingNativeChatImage[]
  files: readonly PendingNativeChatFile[]
  fontScale?: number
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
  const { openImage, imageSource } = useContext(MobileNativeChatRowOverlaysContext)
  const thumbnailSize =
    fontScale === undefined ? FILE_CARD_HEIGHT : nativeChatImageThumbnailSize(fontScale)
  // Keep the preview's centre outside the remove target, even at the smallest tile size.
  const imageGutter =
    openImage && onRemoveImage
      ? Math.max(0, REMOVE_TARGET_SIZE - Math.floor(thumbnailSize / 2) + 1)
      : 0
  const fallbackLabel = t('chat.composerAttachments.attachedImage', 'Attached image')
  const thumbnails = useMemo(
    () =>
      images.map((image) => {
        const label = image.path.split(/[\\/]/).at(-1) || fallbackLabel
        const reference = mobileNativeChatImageReference(
          image.previewUri,
          image.path,
          !!imageSource
        )
        return { ...image, label, preview: reference ? { ...reference, label } : null }
      }),
    [images, fallbackLabel, imageSource]
  )
  const paths = useMemo(
    () => thumbnails.flatMap(({ preview }) => (preview && 'path' in preview ? [preview.path] : [])),
    [thumbnails]
  )
  const hostUris = useMobileNativeChatHostImages(imageSource, paths)
  if (images.length === 0 && files.length === 0) {
    return null
  }
  const pastedText = t('chat.textAttachmentPreview.pastedText', 'Pasted text')
  const previews = thumbnails.flatMap(({ preview }) => (preview ? [preview] : []))
  return (
    <ScrollView
      horizontal
      keyboardShouldPersistTaps="always"
      showsHorizontalScrollIndicator={false}
      style={styles.strip}
      contentContainerStyle={styles.stripContent}
    >
      {thumbnails.map((image, index) => {
        const { preview } = image
        const uri = preview && ('uri' in preview ? preview.uri : hostUris?.get(preview.path))
        return (
          <View key={image.id} style={{ paddingTop: imageGutter }}>
            <MobileNativeChatImageThumbnail
              uri={uri ?? undefined}
              label={image.label}
              size={thumbnailSize}
              onPress={
                openImage && preview
                  ? () => {
                      Keyboard.dismiss()
                      openImage({
                        images: previews,
                        index: previews.indexOf(preview),
                        hostUris
                      })
                    }
                  : undefined
              }
            >
              {image.path ? null : (
                <View
                  style={styles.uploading}
                  pointerEvents="none"
                  accessibilityLabel={t(
                    'chat.composerAttachments.uploadingImage',
                    'Uploading image'
                  )}
                >
                  <ActivityIndicator size="small" color={colors.onAccent} />
                </View>
              )}
              {numbered ? (
                <View style={styles.number} pointerEvents="none">
                  <Text style={styles.numberText}>{index + 1}</Text>
                </View>
              ) : null}
            </MobileNativeChatImageThumbnail>
            {onRemoveImage ? (
              <RemoveBadge
                label={t('chat.composerAttachments.removeImage', 'Remove image')}
                onPress={() => onRemoveImage(image.id)}
                glyphTop={openImage ? Math.max(0, imageGutter - 5) : undefined}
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
  )
}

function RemoveBadge({
  label,
  onPress,
  glyphTop
}: {
  label: string
  onPress: () => void
  glyphTop?: number
}) {
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      style={({ pressed }) => [
        glyphTop === undefined ? styles.removeBadge : styles.removeTarget,
        pressed && pressedStyle
      ]}
      onPress={onPress}
      hitSlop={glyphTop === undefined ? 12 : undefined}
    >
      <View style={[styles.remove, { marginTop: glyphTop }]} pointerEvents="none">
        <X size={11} color={colors.textPrimary} strokeWidth={3} />
      </View>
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
    paddingTop: 5,
    paddingLeft: 2,
    paddingRight: 5
  },
  fileCard: {
    height: FILE_CARD_HEIGHT,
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
  removeTarget: {
    position: 'absolute',
    top: 0,
    right: 0,
    zIndex: 1,
    width: REMOVE_TARGET_SIZE,
    height: REMOVE_TARGET_SIZE,
    alignItems: 'flex-end'
  },
  removeBadge: {
    position: 'absolute',
    top: -5,
    right: -5
  },
  remove: {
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
