import { useContext, useEffect, useMemo, useRef, useState } from 'react'
import { Pressable, Text, View, type HostInstance } from 'react-native'
import { ImageFadeIn } from '../../../../components/motion/ImageFadeIn'
import { MobileMarkdownRemoteImageGate } from '../../../../components/markdown/blocks/MobileMarkdownRemoteImageGate'
import { classifyRemoteImageRefBlock } from '#shared/native-chat/media/remote-chat-image-url'
import type { NativeChatViewedImage } from '#shared/native-chat/tools/native-chat-tool-viewed-images'
import {
  MobileNativeChatImageRowContext,
  MobileNativeChatRowOverlaysContext,
  type MobileNativeChatViewedImage
} from '../message-actions/mobile-native-chat-row-overlays'
import {
  CHAT_IMAGE_TOO_LARGE,
  isRenderableImageUri,
  readHostChatImage,
  type MobileNativeChatImageSource
} from '../../visual/mobile-native-chat-image-preview'
import { mobileNativeChatImageLabel } from './mobile-native-chat-image-label'
import {
  CHAT_IMAGE_ASPECT_RATIO,
  chatMetaType,
  stylesSheet
} from '../messages/mobile-native-chat-message-styles'
import { chatReadingSize } from '../../../../theme/chat-reading-size'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { pressedStyle } from '../../../../theme/mobile-theme'
import { useThemedStyles } from '../../../../theme/themed-styles'

export function ImageAttachment({
  block,
  fontScale,
  onLongPress,
  allowRemote = false,
  layout = 'single'
}: {
  block: NativeChatViewedImage
  fontScale: number
  onLongPress?: () => void
  allowRemote?: boolean
  layout?: 'single' | 'grid'
}): React.JSX.Element {
  const remote = !allowRemote ? classifyRemoteImageRefBlock(block) : null
  if (remote) {
    const resolvedBlock = { ...block, url: remote.url }
    return (
      <MobileMarkdownRemoteImageGate
        key={remote.url}
        remote={remote}
        alt={block.alt}
        renderLoaded={() => (
          <ImageAttachment
            block={resolvedBlock}
            fontScale={fontScale}
            onLongPress={onLongPress}
            allowRemote
            layout={layout}
          />
        )}
      />
    )
  }
  return (
    <ImageAttachmentContent
      block={block}
      fontScale={fontScale}
      onLongPress={onLongPress}
      layout={layout}
    />
  )
}

type HostRead = {
  source: MobileNativeChatImageSource
  path: string
  round: number
  uri: string | null
  /** Whether the file itself could not be read, even when `uri` is its saved copy. */
  fileFailed: boolean
  /** The connection the read went out on, so a failure from a since-replaced one retries. */
  connectedAt: number | null
}

// Host paths cannot load on the phone; the chat's host reads them. A device preview that no longer
// decodes falls back to that read, and a failed read stays retryable.
function ImageAttachmentContent({
  block,
  fontScale,
  onLongPress,
  layout
}: {
  block: NativeChatViewedImage
  fontScale: number
  onLongPress?: () => void
  layout: 'single' | 'grid'
}): React.JSX.Element {
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const { openImage, registerImage, failImage, imageSource } = useContext(
    MobileNativeChatRowOverlaysContext
  )
  const thumb = useRef<HostInstance>(null)
  const direct = block.url ?? block.path
  const [failedDirect, setFailedDirect] = useState<string | null>(null)
  const [round, setRound] = useState(0)
  const renderable = isRenderableImageUri(direct) && direct !== failedDirect ? direct : null
  const hostPath =
    !renderable && imageSource && block.path && !isRenderableImageUri(block.path)
      ? block.path
      : null
  const { fallbackPath } = block
  const [hostRead, setHostRead] = useState<HostRead | null>(null)
  useEffect(() => {
    if (!imageSource || !hostPath) {
      return
    }
    const unmounted = new AbortController()
    const connectedAt = imageSource.client.getLastConnectedAt()
    const readHost = async (): Promise<void> => {
      // Only the saved copy is cached, so page a large original only when no copy can be shown.
      const file = await readHostChatImage(imageSource, hostPath, unmounted.signal, {
        pageOversized: !fallbackPath
      })
      let uri = file === CHAT_IMAGE_TOO_LARGE ? null : file
      let fileFailed = uri === null
      if (uri === null && fallbackPath) {
        uri = await readHostChatImage(imageSource, fallbackPath, unmounted.signal)
        if (uri === null && file === CHAT_IMAGE_TOO_LARGE) {
          uri = await readHostChatImage(imageSource, hostPath, unmounted.signal)
          fileFailed = uri === null
        }
      }
      if (!unmounted.signal.aborted) {
        setHostRead({ source: imageSource, path: hostPath, round, uri, fileFailed, connectedAt })
      }
    }
    void readHost()
    return () => unmounted.abort()
  }, [imageSource, hostPath, fallbackPath, round])
  // A retry keeps drawing the copy it hopes to replace.
  const read =
    hostPath &&
    hostRead?.path === hostPath &&
    hostRead.source === imageSource &&
    (hostRead.round === round || hostRead.uri !== null)
      ? hostRead
      : null
  const hostReadFailed = read !== null && read.uri === null
  const failedOn = read?.fileFailed && read.round === round ? read.connectedAt : undefined
  useEffect(() => {
    if (failedOn === undefined || !imageSource) {
      return
    }
    // A read that failed while the host was away retries on the next connection, even one already up.
    const { client } = imageSource
    const reconnected = (): boolean =>
      client.getState() === 'connected' && client.getLastConnectedAt() !== failedOn
    if (reconnected()) {
      setRound((value) => value + 1)
      return
    }
    return client.onStateChange(() => {
      if (reconnected()) {
        setRound((value) => value + 1)
      }
    })
  }, [failedOn, imageSource])
  const uri = renderable ?? read?.uri ?? null
  const label = block.alt?.trim() || t('chat.nativeChatProse.attachedImage', 'Attached image')
  // Keyed by the block, not the URI drawn, so a preview falling back to the host keeps an open viewer's place.
  const source = renderable || hostPath || failedDirect ? (block.path ?? direct ?? null) : null
  const failed = hostReadFailed || (failedDirect !== null && !hostPath)
  const row = useContext(MobileNativeChatImageRowContext)
  const slot = useMemo(() => (source ? { row, source } : null), [source, row])
  const viewed = useMemo<MobileNativeChatViewedImage | null>(
    () => (slot ? { uri, label, slot, ...(failed ? { failed: true } : {}) } : null),
    [slot, uri, label, failed]
  )
  // Joins before it loads, so the viewer can step to it and show it once it arrives.
  useEffect(
    () => (viewed ? registerImage?.(viewed, () => thumb.current) : undefined),
    [viewed, registerImage]
  )
  // Never the host's path (another person's folders on a shared agent): the desktop's label.
  const placeholder = `🖼 ${block.path ? mobileNativeChatImageLabel(block, t) : label}`
  const isGrid = layout === 'grid'
  const thumbStyle = isGrid ? styles.imageGridThumb : styles.imageThumb
  if (hostPath && !read) {
    if (round === 0) {
      return <View ref={thumb} style={thumbStyle} accessibilityLabel={label} />
    }
    // A retry keeps the row's place and says it is working; the read can wait up to 15 s.
    const loading = t('chat.nativeChatProse.imageLoading', 'Loading image…')
    if (isGrid) {
      return (
        <View
          ref={thumb}
          style={styles.imageGridFallback}
          accessible
          accessibilityLabel={`${label}. ${loading}`}
          accessibilityLiveRegion="polite"
        >
          <Text style={[styles.imageGridFallbackText, chatMetaType(fontScale)]} numberOfLines={2}>
            {loading}
          </Text>
        </View>
      )
    }
    return (
      <View
        ref={thumb}
        accessible
        accessibilityLabel={`${label}. ${loading}`}
        accessibilityLiveRegion="polite"
      >
        <Text style={[styles.imageRef, { fontSize: chatReadingSize().body * fontScale }]}>
          {placeholder}
        </Text>
        <Text style={[styles.imageRetry, chatMetaType(fontScale)]}>{loading}</Text>
      </View>
    )
  }
  if (!viewed || !uri) {
    const retry = hostPath
      ? () => setRound((value) => value + 1)
      : failedDirect
        ? () => setFailedDirect(null)
        : null
    if (!retry) {
      if (isGrid) {
        return (
          <View ref={thumb} style={styles.imageGridFallback} accessible accessibilityLabel={label}>
            <Text style={[styles.imageGridFallbackText, chatMetaType(fontScale)]} numberOfLines={2}>
              {placeholder}
            </Text>
          </View>
        )
      }
      return (
        <Text
          ref={thumb}
          style={[styles.imageRef, { fontSize: chatReadingSize().body * fontScale }]}
        >
          {placeholder}
        </Text>
      )
    }
    const unavailable = t('chat.nativeChatProse.imageUnavailable', "Couldn't load image")
    if (isGrid) {
      return (
        <Pressable
          ref={thumb}
          style={({ pressed }) => [styles.imageGridFallback, pressed && pressedStyle]}
          onPress={retry}
          accessibilityLiveRegion={round > 0 ? 'polite' : 'none'}
          onLongPress={onLongPress}
          accessibilityRole="button"
          accessibilityLabel={`${label}. ${unavailable}`}
          accessibilityHint={t('chat.nativeChatProse.retryImageHint', 'Tries to load it again')}
        >
          <Text style={[styles.imageGridFallbackText, chatMetaType(fontScale)]} numberOfLines={2}>
            {t('chat.nativeChatProse.imageRetry', "Couldn't load image · Tap to retry")}
          </Text>
        </Pressable>
      )
    }
    return (
      <Pressable
        ref={thumb}
        style={({ pressed }) => pressed && pressedStyle}
        onPress={retry}
        // Only a retry's outcome is announced, not every failed image as the chat first draws.
        accessibilityLiveRegion={round > 0 ? 'polite' : 'none'}
        onLongPress={onLongPress}
        accessibilityRole="button"
        accessibilityLabel={`${label}. ${unavailable}`}
        accessibilityHint={t('chat.nativeChatProse.retryImageHint', 'Tries to load it again')}
      >
        <Text style={[styles.imageRef, { fontSize: chatReadingSize().body * fontScale }]}>
          {placeholder}
        </Text>
        <Text style={[styles.imageRetry, chatMetaType(fontScale)]}>
          {t('chat.nativeChatProse.imageRetry', "Couldn't load image · Tap to retry")}
        </Text>
      </Pressable>
    )
  }
  // An expired preview loads the host's copy; other undecodable images stay openable for the viewer.
  const onError = (): void => {
    if (renderable && imageSource && block.path && !isRenderableImageUri(block.path)) {
      setFailedDirect(renderable)
    } else {
      failImage?.(viewed)
    }
  }

  return (
    <Pressable
      ref={thumb}
      style={({ pressed }) => [isGrid && styles.imageGridPress, pressed && pressedStyle]}
      onPress={() => openImage?.(viewed)}
      onLongPress={onLongPress}
      accessibilityRole="imagebutton"
      accessibilityLabel={label}
      accessibilityHint={t('chat.nativeChatProse.openImageHint', 'Opens the image full size')}
    >
      <View style={thumbStyle}>
        <ImageFadeIn
          uri={uri}
          aspectRatio={isGrid ? 1 : CHAT_IMAGE_ASPECT_RATIO}
          resizeMode={isGrid ? 'cover' : 'contain'}
          onError={onError}
        />
      </View>
    </Pressable>
  )
}
