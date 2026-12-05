// A comment's images and files on the phone, as the desktop draws them: images fitted to the card (one
// at its own shape, two side by side, more in rows of three; past six, five and a "+N"), read from the
// bot's host, opening the image viewer over all of them; files as buttons that open like file links.
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Image, Pressable, Text, View, type LayoutChangeEvent } from 'react-native'
import {
  botItemCommentImages,
  type BotItemCommentImage
} from '../../../../src/shared/bots/bot-items'
import { botItemCommentFiles } from '../../../../src/shared/bots/bot-item-comment-files'
import { isNativeChatPastedImagePath } from '../../../../src/shared/native-chat/attachments/native-chat-image-label'
import { stripSentImagePromptMarkers } from '../../../../src/shared/native-chat/transcript/images/native-chat-sent-image-prompt-markers'
import { chatTextAttachmentName } from '../../../../src/shared/native-chat/attachments/native-chat-text-attachment-references'
import { MobileImageViewer } from '../../files/media/presentation/MobileImageViewer'
import { MobileImageViewerActions } from '../../session/native-chat/visual/MobileImageViewerActions'
import {
  readHostChatImage,
  type MobileNativeChatImageSource
} from '../../session/native-chat/visual/mobile-native-chat-image-preview'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { feedback, radii, spacing, typography } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
const SHOWN = 5
const GAP = 6
const ONE_MAX_HEIGHT = 220
const BLANK_IMAGE =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII='

type Reads = {
  uris: Record<string, string | null>
  read: (path: string) => void
}

type CommentImage = {
  path: string
  caption: string | null
  label: string
}

/** Each image read from the host once, for its tile and the viewer alike. */
function useHostImages(source: MobileNativeChatImageSource | null): Reads {
  const [uris, setUris] = useState<Record<string, string | null>>({})
  const loaded = useRef(new Set<string>())
  const inFlight = useRef(new Set<string>())
  const unmounted = useRef(new AbortController())
  useEffect(() => {
    const controller = new AbortController()
    unmounted.current = controller
    return () => {
      controller.abort()
      inFlight.current.clear()
    }
  }, [source])
  const read = useCallback(
    (path: string) => {
      if (!source || loaded.current.has(path) || inFlight.current.has(path)) {
        return
      }
      inFlight.current.add(path)
      const { signal } = unmounted.current
      void readHostChatImage(source, path, signal).then((uri) => {
        if (signal.aborted) {
          return
        }
        inFlight.current.delete(path)
        // A failed read may be tried again by the next tile or viewer that asks.
        if (uri !== null) {
          loaded.current.add(path)
        }
        setUris((current) => ({ ...current, [path]: uri }))
      })
    },
    [source]
  )
  return { uris, read }
}

function Tile({
  image,
  reads,
  width,
  height,
  onOpen
}: {
  image: CommentImage
  reads: Reads
  width: number
  height: number | null
  onOpen: () => void
}) {
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const [aspect, setAspect] = useState<number | null>(null)
  const { read } = reads
  useEffect(() => read(image.path), [read, image.path])
  const uri = reads.uris[image.path]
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
      <Image
        source={{ uri }}
        style={styles.image}
        resizeMode="cover"
        onLoad={({ nativeEvent }) =>
          nativeEvent.source.height > 0 &&
          setAspect(nativeEvent.source.width / nativeEvent.source.height)
        }
      />
    </Pressable>
  )
}

function Viewer({
  images,
  index,
  reads,
  onIndex
}: {
  images: readonly CommentImage[]
  index: number
  reads: Reads
  onIndex: (index: number | null) => void
}) {
  const image = images[index]!
  const { read } = reads
  // The neighbours too, so a step lands on a read image. Keyed by path, not the images array (fresh
  // each render): a read that fails re-renders, and must not ask again until the viewer steps.
  const nearby = [index - 1, index, index + 1]
    .flatMap((near) => images[near]?.path ?? [])
    .join('\0')
  useEffect(() => {
    for (const path of nearby ? nearby.split('\0') : []) {
      read(path)
    }
  }, [read, index, nearby])
  // Shown until the next image's bytes arrive, so a step never closes the viewer.
  const [shown, setShown] = useState<string | null>(null)
  const fresh = reads.uris[image.path]
  if (fresh && fresh !== shown) {
    setShown(fresh)
  }
  // A failed read shows an empty stage under its name, never the last image.
  const uri = fresh === null ? BLANK_IMAGE : (fresh ?? shown)
  if (!uri) {
    return null
  }
  const many = images.length > 1
  return (
    <MobileImageViewer
      uri={uri}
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

/** A comment's images, fitted to the card or right-aligned above its chat bubble. */
export function MobileBotItemCommentImages({
  images: commentImages,
  source,
  inChat = false
}: {
  images: readonly BotItemCommentImage[]
  source: MobileNativeChatImageSource | null
  inChat?: boolean
}): React.JSX.Element | null {
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const images = commentImages.map(({ path, name }): CommentImage => {
    const caption = isNativeChatPastedImagePath(name) ? null : name
    return {
      path,
      caption,
      label: caption ?? t('chat.nativeChatProse.attachedImage', 'Attached image')
    }
  })
  const reads = useHostImages(source)
  const [width, setWidth] = useState(0)
  const [all, setAll] = useState(false)
  const [viewing, setViewing] = useState<number | null>(null)
  if (images.length === 0) {
    return null
  }
  const folded = images.length > SHOWN + 1 && !all
  const shown = folded ? images.slice(0, SHOWN) : images
  const columns = images.length === 1 ? 1 : images.length === 2 ? 2 : 3
  const cell = width > 0 ? (width - GAP * (columns - 1)) / columns : 0
  const height = columns === 1 ? null : columns === 2 ? (cell * 3) / 4 : cell
  return (
    <>
      <View
        style={[styles.grid, !inChat && styles.gridBelowText]}
        onLayout={(event: LayoutChangeEvent) => setWidth(event.nativeEvent.layout.width)}
      >
        {cell > 0
          ? shown.map((image, index) => (
              <View
                key={image.path}
                style={[{ width: cell }, inChat && columns === 1 && styles.tileEnd]}
              >
                <Tile
                  image={image}
                  reads={reads}
                  width={cell}
                  height={height}
                  onOpen={() => setViewing(index)}
                />
                {!inChat && columns < 3 && image.caption ? (
                  <Text style={styles.caption} numberOfLines={1}>
                    {image.caption}
                  </Text>
                ) : null}
              </View>
            ))
          : null}
        {cell > 0 && images.length > SHOWN + 1 ? (
          <Pressable
            onPress={() => setAll(folded)}
            accessibilityRole="button"
            style={({ pressed }) => [
              styles.tile,
              styles.placeholder,
              { width: cell, height: cell },
              pressed && { opacity: feedback.pressedOpacity }
            ]}
          >
            <Text style={styles.more}>
              {folded ? `+${images.length - SHOWN}` : t('bots.items.comment.showLess', 'Show less')}
            </Text>
          </Pressable>
        ) : null}
      </View>
      {viewing !== null ? (
        <Viewer images={images} index={viewing} reads={reads} onIndex={setViewing} />
      ) : null}
    </>
  )
}

/** `children` (the comment's words), then its images, then its files as links. */
export function MobileBotItemCommentAttachments({
  data,
  client,
  onOpenFile,
  children
}: MobileBotItemAttachmentSource & {
  data: Record<string, unknown>
  children?: ReactNode
}) {
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const images = botItemCommentImages(data)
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
      {files.length > 0 ? (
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
                style={styles.fileName}
                numberOfLines={1}
              >
                {name}
              </Text>
            )
          })}
        </View>
      ) : null}
    </View>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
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
  caption: { marginTop: 2, fontSize: typography.metaSize, color: colors.textMuted },
  more: { fontSize: typography.metaSize, color: colors.textMuted },
  files: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    columnGap: spacing.md,
    rowGap: 4,
    marginTop: spacing.xs
  },
  fileName: {
    flexShrink: 1,
    fontSize: 13,
    color: colors.accentBlue,
    textDecorationLine: 'underline'
  }
}))
