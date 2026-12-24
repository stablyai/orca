// A comment's images and files on the phone, as the desktop draws them: images fitted to the card (one
// at its own shape, two side by side, more in rows of three; past six, five and a "+N"), read from the
// bot's host, opening the image viewer over all of them; files as buttons that open like file links.
import { useMemo, useState, type ReactNode } from 'react'
import {
  Image,
  Platform,
  Pressable,
  Text,
  View,
  type HostInstance,
  type LayoutChangeEvent
} from 'react-native'
import { botItemCommentImages, type BotItemCommentImage } from '#shared/bots/items/bot-items'
import { botItemCommentFiles } from '#shared/bots/items/bot-item-comment-files'
import { isNativeChatPastedImagePath } from '#shared/native-chat/attachments/native-chat-image-label'
import { stripSentImagePromptMarkers } from '#shared/native-chat/transcript/images/native-chat-sent-image-prompt-markers'
import { chatTextAttachmentName } from '#shared/native-chat/attachments/native-chat-text-attachment-references'
import { MobileImageViewer } from '../../files/media/presentation/MobileImageViewer'
import { MobileImageViewerActions } from '../../session/native-chat/visual/MobileImageViewerActions'
import type { MobileNativeChatImageSource } from '../../session/native-chat/visual/mobile-native-chat-image-preview'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { feedback, radii, spacing, type } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import {
  useBotItemCommentHostImages,
  useWebCommentImageGridVisible
} from './use-bot-item-comment-images'

export const MOBILE_BOT_ITEM_IMAGES_SHOWN = 5
const GAP = 6
const ONE_MAX_HEIGHT = 220

export type MobileCommentImage = {
  path: string
  caption: string | null
  label: string
}

export function toMobileCommentImages(
  commentImages: readonly BotItemCommentImage[],
  attachedImageLabel: string
): MobileCommentImage[] {
  return commentImages.map(({ path, name }): MobileCommentImage => {
    const caption = isNativeChatPastedImagePath(name) ? null : name
    return {
      path,
      caption,
      label: caption ?? attachedImageLabel
    }
  })
}

function Tile({
  image,
  uri,
  width,
  height,
  onOpen
}: {
  image: MobileCommentImage
  uri: string | null | undefined
  width: number
  height: number | null
  onOpen: () => void
}) {
  const styles = useThemedStyles(mobileBotItemCommentAttachmentStyles)
  const t = useMobileTranslation()
  const [aspect, setAspect] = useState<number | null>(null)
  // One image keeps its own shape, up to the card's width and 220 pt tall.
  const size =
    height !== null
      ? { width, height }
      : aspect
        ? aspect * ONE_MAX_HEIGHT > width
          ? { width, height: width / aspect }
          : { width: aspect * ONE_MAX_HEIGHT, height: ONE_MAX_HEIGHT }
        : { width: Math.min(width, 160), height: 120 }
  if (!uri) {
    return (
      <View style={[styles.tile, size, styles.placeholder]} accessibilityLabel={image.label}>
        {uri === null ? (
          <Text style={styles.caption} numberOfLines={1}>
            {image.label}
          </Text>
        ) : null}
      </View>
    )
  }
  return (
    <Pressable
      onPress={onOpen}
      style={({ pressed }) => [styles.tile, size, pressed && { opacity: feedback.pressedOpacity }]}
      accessibilityRole="imagebutton"
      accessibilityLabel={image.label}
      accessibilityHint={t('chat.nativeChatProse.openImageHint', 'Opens the image full size')}
    >
      {/* React Native Web forwards a detached load event without the image dimensions. */}
      {Platform.OS === 'web' && height === null ? (
        <img
          src={uri}
          alt=""
          draggable={false}
          style={{ width: '100%', height: '100%', objectFit: 'cover' }}
          onLoad={({ currentTarget: { naturalWidth, naturalHeight } }) => {
            if (naturalWidth && naturalHeight) {
              setAspect(naturalWidth / naturalHeight)
            }
          }}
        />
      ) : (
        <Image
          source={{ uri }}
          style={styles.image}
          resizeMode="cover"
          onLoad={({ nativeEvent: { source } }) => {
            if (source?.height && source.width) {
              setAspect(source.width / source.height)
            }
          }}
        />
      )}
    </Pressable>
  )
}

export function MobileCommentImageViewer({
  images,
  index,
  uri,
  onIndex
}: {
  images: readonly MobileCommentImage[]
  index: number
  uri: string | null | undefined
  onIndex: (index: number | null) => void
}) {
  const image = images[index]!
  const many = images.length > 1
  return (
    <MobileImageViewer
      uri={uri ?? null}
      failed={uri === null}
      occurrence={index}
      label={image.label}
      actions={MobileImageViewerActions}
      onClose={() => onIndex(null)}
      {...(many
        ? {
            onPrevious: index > 0 ? () => onIndex(index - 1) : null,
            onNext: index < images.length - 1 ? () => onIndex(index + 1) : null
          }
        : {})}
    />
  )
}

/** A comment's words without the [Image #N] its send wrote for its images, nor its files' `@path`s, as
 *  desktop and chat show them. */
export function mobileBotItemCommentWords(data: Record<string, unknown>): string {
  const text = typeof data.text === 'string' ? data.text : ''
  return botItemCommentFiles(stripSentImagePromptMarkers(text, botItemCommentImages(data).length))
    .words
}

export type MobileBotItemAttachmentSource = {
  /** The bot's host, which comment images are read from. */
  client: RpcClient | null
  onOpenFile?: (path: string) => void
}

export function MobileCommentImageGrid({
  images,
  uris,
  inChat,
  width,
  onWidth,
  gridRef,
  all,
  onToggleAll,
  onOpenPath
}: {
  images: readonly MobileCommentImage[]
  uris: Record<string, string | null>
  inChat: boolean
  width: number
  onWidth: (width: number) => void
  gridRef?: (node: HostInstance | null) => void
  all: boolean
  onToggleAll: (nextAll: boolean) => void
  onOpenPath: (path: string, index: number) => void
}): React.JSX.Element | null {
  const styles = useThemedStyles(mobileBotItemCommentAttachmentStyles)
  const t = useMobileTranslation()
  if (images.length === 0) {
    return null
  }
  const folded = images.length > MOBILE_BOT_ITEM_IMAGES_SHOWN + 1 && !all
  const shown = folded ? images.slice(0, MOBILE_BOT_ITEM_IMAGES_SHOWN) : images
  const columns = images.length === 1 ? 1 : images.length === 2 ? 2 : 3
  const cell = width > 0 ? (width - GAP * (columns - 1)) / columns : 0
  const height = columns === 1 ? null : columns === 2 ? (cell * 3) / 4 : cell
  return (
    <View
      ref={gridRef}
      style={[styles.grid, !inChat && styles.gridBelowText]}
      onLayout={(event: LayoutChangeEvent) => onWidth(event.nativeEvent.layout.width)}
    >
      {cell > 0
        ? shown.map((image, index) => (
            <View
              key={image.path}
              style={[{ width: cell }, inChat && columns === 1 && styles.tileEnd]}
            >
              <Tile
                image={image}
                uri={uris[image.path]}
                width={cell}
                height={height}
                onOpen={() => onOpenPath(image.path, index)}
              />
              {!inChat && columns < 3 && image.caption ? (
                <Text style={styles.caption} numberOfLines={1}>
                  {image.caption}
                </Text>
              ) : null}
            </View>
          ))
        : null}
      {cell > 0 && images.length > MOBILE_BOT_ITEM_IMAGES_SHOWN + 1 ? (
        <Pressable
          onPress={() => onToggleAll(folded)}
          accessibilityRole="button"
          style={({ pressed }) => [
            styles.tile,
            styles.placeholder,
            { width: cell, height: cell },
            pressed && { opacity: feedback.pressedOpacity }
          ]}
        >
          <Text style={styles.more}>
            {folded
              ? `+${images.length - MOBILE_BOT_ITEM_IMAGES_SHOWN}`
              : t('bots.items.comment.showLess', 'Show less')}
          </Text>
        </Pressable>
      ) : null}
    </View>
  )
}

/** A comment's images, fitted to the card or right-aligned above its chat bubble. */
export function MobileBotItemCommentImages({
  images: commentImages,
  source,
  inChat = false,
  visible: visibleProp = true
}: {
  images: readonly BotItemCommentImage[]
  source: MobileNativeChatImageSource | null
  inChat?: boolean
  /** False while offscreen: skips host reads and drops retained base64 URIs until visible again. */
  visible?: boolean
}): React.JSX.Element | null {
  const t = useMobileTranslation()
  const attachedImageLabel = t('chat.nativeChatProse.attachedImage', 'Attached image')
  const images = toMobileCommentImages(commentImages, attachedImageLabel)
  const [gridNode, setGridNode] = useState<HostInstance | null>(null)
  const webVisible = useWebCommentImageGridVisible(gridNode)
  const visible = visibleProp && webVisible
  const [width, setWidth] = useState(0)
  const [all, setAll] = useState(false)
  const [viewing, setViewing] = useState<number | null>(null)
  const activeViewing = viewing !== null && viewing < images.length ? viewing : null
  if (viewing !== activeViewing) {
    setViewing(activeViewing)
  }
  const folded = images.length > MOBILE_BOT_ITEM_IMAGES_SHOWN + 1 && !all
  const shown = folded ? images.slice(0, MOBILE_BOT_ITEM_IMAGES_SHOWN) : images
  const viewerPaths =
    activeViewing !== null
      ? [activeViewing - 1, activeViewing, activeViewing + 1].flatMap(
          (near) => images[near]?.path ?? []
        )
      : []
  const retainedPaths = [
    ...(visible && width > 0 ? shown.map((image) => image.path) : []),
    ...viewerPaths
  ].filter(Boolean)
  const uris = useBotItemCommentHostImages(source, retainedPaths, viewerPaths, activeViewing)
  if (images.length === 0) {
    return null
  }
  return (
    <>
      <MobileCommentImageGrid
        images={images}
        uris={uris}
        inChat={inChat}
        width={width}
        onWidth={setWidth}
        gridRef={Platform.OS === 'web' ? setGridNode : undefined}
        all={all}
        onToggleAll={setAll}
        onOpenPath={(_path, index) => setViewing(index)}
      />
      {activeViewing !== null ? (
        <MobileCommentImageViewer
          images={images}
          index={activeViewing}
          uri={uris[images[activeViewing]!.path]}
          onIndex={setViewing}
        />
      ) : null}
    </>
  )
}

export function MobileCommentFileLinks({
  files,
  onOpenFile,
  fontScale
}: {
  files: readonly string[]
  onOpenFile?: (path: string) => void
  fontScale: number
}): React.JSX.Element | null {
  const styles = useThemedStyles(mobileBotItemCommentAttachmentStyles)
  const t = useMobileTranslation()
  if (files.length === 0) {
    return null
  }
  const scaledFileName =
    fontScale !== 1
      ? {
          fontSize: type.body.fontSize * fontScale,
          lineHeight: type.body.lineHeight * fontScale
        }
      : null
  return (
    <View style={styles.files}>
      {files.map((path) => {
        const name = chatTextAttachmentName(
          path,
          t('components.native-chat.composer.pastedTextLabel', 'Pasted text')
        )
        return (
          <Text
            key={path}
            onPress={onOpenFile ? () => onOpenFile(path) : undefined}
            accessibilityRole="link"
            accessibilityLabel={name}
            style={scaledFileName ? [styles.fileName, scaledFileName] : styles.fileName}
            numberOfLines={1}
          >
            {name}
          </Text>
        )
      })}
    </View>
  )
}

/** `children` (the comment's words), then its images, then its files as links. */
export function MobileBotItemCommentAttachments({
  data,
  client,
  onOpenFile,
  fontScale = 1,
  children
}: MobileBotItemAttachmentSource & {
  data: Record<string, unknown>
  fontScale?: number
  children?: ReactNode
}) {
  const images = useMemo(() => botItemCommentImages(data), [data])
  const { files } = botItemCommentFiles(typeof data.text === 'string' ? data.text : '')
  // Store paths read from the attachment store, which needs no workspace.
  const imageSource = useMemo(() => (client ? { client, worktreeId: '' } : null), [client])
  if (images.length === 0 && files.length === 0) {
    return children
  }
  return (
    <View>
      {children}
      <MobileBotItemCommentImages images={images} source={imageSource} />
      <MobileCommentFileLinks files={files} onOpenFile={onOpenFile} fontScale={fontScale} />
    </View>
  )
}

export const mobileBotItemCommentAttachmentStyles = themedStyleSheet((colors) => ({
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: GAP },
  gridBelowText: { marginTop: spacing.xs },
  tileEnd: { alignItems: 'flex-end' },
  tile: {
    borderRadius: radii.surface,
    overflow: 'hidden',
    borderWidth: 1,
    borderColor: colors.borderSubtle,
    backgroundColor: colors.bgRaised
  },
  placeholder: { alignItems: 'center', justifyContent: 'center', paddingHorizontal: spacing.xs },
  image: { width: '100%', height: '100%' },
  caption: { ...type.meta, marginTop: 2, color: colors.textMuted },
  more: { ...type.footnote, fontWeight: '500', color: colors.textMuted },
  files: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    columnGap: spacing.md,
    rowGap: spacing.sm,
    marginTop: spacing.sm
  },
  fileName: {
    ...type.body,
    flexShrink: 1,
    maxWidth: '100%',
    color: colors.accentBlue,
    textDecorationLine: 'underline'
  }
}))
