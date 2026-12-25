// Renders a Bot Item comment's Markdown body with inline image attachments resolved strictly against
// that comment's own committed image attachments, deduplicating matched images from the bottom grid.
import { useCallback, useContext, useMemo, useState, type ReactNode } from 'react'
import {
  Image,
  Platform,
  Pressable,
  Text,
  View,
  type HostInstance,
  type LayoutChangeEvent
} from 'react-native'
import { botItemCommentImages } from '../../../../src/shared/bots/items/bot-items'
import {
  collectBotItemInlineImageMatches,
  matchBotItemCommentImage
} from '../../../../src/shared/bots/bot-item-inline-images'
import { botItemCommentFiles } from '../../../../src/shared/bots/items/bot-item-comment-files'
import { classifyRemoteChatImageUrl } from '../../../../src/shared/native-chat/media/remote-chat-image-url'
import type { MarkdownImageRender } from '../../components/markdown/blocks/mobile-markdown-blocks'
import { MarkdownTableContext } from '../../components/markdown/blocks/MobileMarkdownEdgeFadeScroll'
import { MobileMarkdownRemoteImage } from '../../components/markdown/blocks/MobileMarkdownRemoteImage'
import { MobileMarkdownRemoteImageGate } from '../../components/markdown/blocks/MobileMarkdownRemoteImageGate'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { feedback, radii, spacing, type } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import {
  MOBILE_BOT_ITEM_IMAGES_SHOWN,
  MobileCommentFileLinks,
  MobileCommentImageGrid,
  MobileCommentImageViewer,
  mobileBotItemCommentAttachmentStyles,
  mobileBotItemCommentWords,
  toMobileCommentImages,
  type MobileBotItemAttachmentSource,
  type MobileCommentImage
} from './MobileBotItemCommentAttachments'
import {
  useBotItemCommentHostImages,
  useWebCommentImageGridVisible
} from './use-bot-item-comment-images'
import { mobileRenderedInlineImagePaths } from './mobile-inline-image-placement'

const INLINE_MAX_HEIGHT = 240
const INLINE_TABLE_MAX_HEIGHT = 140

function InlineCommentImage({
  image,
  uri,
  onOpen
}: {
  image: MobileCommentImage
  uri: string | null | undefined
  onOpen: () => void
}) {
  const styles = useThemedStyles(mobileBotItemCommentAttachmentStyles)
  const inlineStyles = useThemedStyles(inlineStylesSheet)
  const t = useMobileTranslation()
  const inTable = useContext(MarkdownTableContext)
  const [containerWidth, setContainerWidth] = useState(0)
  const [aspect, setAspect] = useState<number | null>(null)
  const maxHeight = inTable ? INLINE_TABLE_MAX_HEIGHT : INLINE_MAX_HEIGHT
  const size =
    containerWidth > 0
      ? aspect
        ? aspect * maxHeight > containerWidth
          ? { width: containerWidth, height: containerWidth / aspect }
          : { width: aspect * maxHeight, height: maxHeight }
        : { width: Math.min(containerWidth, 160), height: Math.min(120, maxHeight) }
      : { width: inTable ? 128 : 160, height: Math.min(120, maxHeight) }

  return (
    <View
      style={inlineStyles.inlineFrame}
      onLayout={(event: LayoutChangeEvent) => setContainerWidth(event.nativeEvent.layout.width)}
    >
      {!uri ? (
        <View style={[styles.tile, size, styles.placeholder]} accessibilityLabel={image.label}>
          {uri === null ? (
            <Text style={styles.caption} numberOfLines={1}>
              {image.label}
            </Text>
          ) : null}
        </View>
      ) : (
        <Pressable
          onPress={onOpen}
          style={({ pressed }) => [
            styles.tile,
            size,
            pressed && { opacity: feedback.pressedOpacity }
          ]}
          accessibilityRole="imagebutton"
          accessibilityLabel={image.label}
          accessibilityHint={t('chat.nativeChatProse.openImageHint', 'Opens the image full size')}
        >
          <Image
            source={{ uri }}
            style={styles.image}
            resizeMode="contain"
            onLoad={({ nativeEvent }) =>
              nativeEvent.source.height > 0 &&
              setAspect(nativeEvent.source.width / nativeEvent.source.height)
            }
          />
        </Pressable>
      )}
    </View>
  )
}

export function MobileBotItemInlineCommentAttachments({
  data,
  text,
  client,
  onOpenFile,
  fontScale = 1,
  renderBody
}: MobileBotItemAttachmentSource & {
  data: Record<string, unknown>
  text?: string
  fontScale?: number
  renderBody: (renderImage: MarkdownImageRender) => ReactNode
}): React.JSX.Element {
  const inlineStyles = useThemedStyles(inlineStylesSheet)
  const t = useMobileTranslation()
  const attachedImageLabel = t('chat.nativeChatProse.attachedImage', 'Attached image')
  const images = useMemo(() => botItemCommentImages(data), [data])
  const { files } = botItemCommentFiles(typeof data.text === 'string' ? data.text : '')
  const imageSource = useMemo(() => (client ? { client, worktreeId: '' } : null), [client])
  const bodyText = text ?? mobileBotItemCommentWords(data)
  const inlineMatches = useMemo(
    () => collectBotItemInlineImageMatches(bodyText, images),
    [bodyText, images]
  )
  const renderedInlinePaths = useMemo(
    () => mobileRenderedInlineImagePaths(bodyText, images),
    [bodyText, images]
  )
  const galleryImages = useMemo(
    () => toMobileCommentImages(inlineMatches.galleryImages, attachedImageLabel),
    [attachedImageLabel, inlineMatches.galleryImages]
  )
  const bottomImages = useMemo(
    () =>
      toMobileCommentImages(
        images.filter((image) => !renderedInlinePaths.has(image.path)),
        attachedImageLabel
      ),
    [attachedImageLabel, images, renderedInlinePaths]
  )
  const indexByPath = useMemo(() => {
    const map = new Map<string, number>()
    galleryImages.forEach((image, index) => {
      if (!map.has(image.path)) {
        map.set(image.path, index)
      }
    })
    return map
  }, [galleryImages])
  const [containerNode, setContainerNode] = useState<HostInstance | null>(null)
  const visible = useWebCommentImageGridVisible(containerNode)
  const [bottomWidth, setBottomWidth] = useState(0)
  const [all, setAll] = useState(false)
  const [viewing, setViewing] = useState<number | null>(null)
  const activeViewing = viewing !== null && viewing < galleryImages.length ? viewing : null
  if (viewing !== activeViewing) {
    setViewing(activeViewing)
  }
  const bottomFolded = bottomImages.length > MOBILE_BOT_ITEM_IMAGES_SHOWN + 1 && !all
  const bottomShown = bottomFolded
    ? bottomImages.slice(0, MOBILE_BOT_ITEM_IMAGES_SHOWN)
    : bottomImages
  const viewerPaths =
    activeViewing !== null
      ? [activeViewing - 1, activeViewing, activeViewing + 1].flatMap(
          (near) => galleryImages[near]?.path ?? []
        )
      : []
  const retainedPaths = [
    ...(visible ? Array.from(renderedInlinePaths) : []),
    ...(visible && bottomWidth > 0 ? bottomShown.map((image) => image.path) : []),
    ...viewerPaths
  ].filter(Boolean)
  const uris = useBotItemCommentHostImages(imageSource, retainedPaths, viewerPaths, activeViewing)
  const renderImage = useCallback<MarkdownImageRender>(
    (href, alt, width) => {
      const rawHref = href.trim()
      const trimmedAlt = alt.trim()
      const remote = classifyRemoteChatImageUrl(rawHref)
      if (remote) {
        return (
          <MobileMarkdownRemoteImageGate
            key={remote.url}
            remote={remote}
            alt={alt}
            renderLoaded={() => (
              <MobileMarkdownRemoteImage uri={remote.url} alt={alt} width={width} />
            )}
          />
        )
      }
      const matched = matchBotItemCommentImage(rawHref, images)
      if (matched) {
        const index = indexByPath.get(matched.path)
        const image = index !== undefined ? galleryImages[index] : undefined
        if (index !== undefined && image) {
          return (
            <InlineCommentImage
              image={trimmedAlt ? { ...image, label: trimmedAlt } : image}
              uri={uris[matched.path]}
              onOpen={() => setViewing(index)}
            />
          )
        }
      }
      // Unmatched or unsafe local paths stay plain non-interactive text so Markdown never opens host files.
      const fallbackLabel = trimmedAlt || rawHref
      return fallbackLabel ? (
        <Text style={inlineStyles.inlineFallback} numberOfLines={1}>
          {fallbackLabel}
        </Text>
      ) : null
    },
    [galleryImages, images, indexByPath, inlineStyles.inlineFallback, uris]
  )
  return (
    <View ref={Platform.OS === 'web' ? setContainerNode : undefined}>
      {renderBody(renderImage)}
      <MobileCommentImageGrid
        images={bottomImages}
        uris={uris}
        inChat={false}
        width={bottomWidth}
        onWidth={setBottomWidth}
        all={all}
        onToggleAll={setAll}
        onOpenPath={(path) => {
          const index = indexByPath.get(path)
          if (index !== undefined) {
            setViewing(index)
          }
        }}
      />
      <MobileCommentFileLinks files={files} onOpenFile={onOpenFile} fontScale={fontScale} />
      {activeViewing !== null ? (
        <MobileCommentImageViewer
          images={galleryImages}
          index={activeViewing}
          fresh={uris[galleryImages[activeViewing]!.path]}
          onIndex={setViewing}
        />
      ) : null}
    </View>
  )
}

const inlineStylesSheet = themedStyleSheet((colors) => ({
  inlineFrame: { width: '100%', marginVertical: spacing.xs },
  inlineFallback: {
    ...type.footnote,
    alignSelf: 'flex-start',
    color: colors.textMuted,
    backgroundColor: colors.bgRaised,
    borderWidth: 1,
    borderColor: colors.borderSubtle,
    borderRadius: radii.mark,
    paddingHorizontal: spacing.xs,
    paddingVertical: 2
  }
}))
