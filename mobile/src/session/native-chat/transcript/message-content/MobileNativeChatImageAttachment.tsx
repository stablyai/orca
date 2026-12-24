import { useContext, useEffect, useMemo, useRef, useState } from 'react'
import { Image, Pressable, Text, View, type HostInstance } from 'react-native'
import { MobileMarkdownRemoteImageGate } from '../../../../components/markdown/blocks/MobileMarkdownRemoteImageGate'
import { classifyRemoteImageRefBlock } from '../../../../../../src/shared/native-chat/media/remote-chat-image-url'
import type { NativeChatViewedImage } from '../../../../../../src/shared/native-chat/tools/native-chat-tool-viewed-images'
import {
  MobileNativeChatImageRowContext,
  MobileNativeChatRowOverlaysContext,
  type MobileNativeChatViewedImage
} from '../message-actions/mobile-native-chat-row-overlays'
import {
  isRenderableImageUri,
  readHostChatImage,
  type MobileNativeChatImageSource
} from '../../visual/mobile-native-chat-image-preview'
import { mobileNativeChatImageLabel } from './mobile-native-chat-image-label'
import { stylesSheet } from '../messages/mobile-native-chat-message-styles'
import { chatReadingSize } from '../../../../theme/chat-reading-size'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { pressedStyle, typography } from '../../../../theme/mobile-theme'
import { useThemedStyles } from '../../../../theme/themed-styles'
import { shortAttachmentDisplayName } from '../../../../files/attachments/mobile-attachment-display-name'
import { nonImageFileRef, SentFileRef } from './MobileNativeChatSentFileRef'

export function ImageAttachment({
  block,
  fontScale,
  onLongPress,
  allowRemote = false
}: {
  block: NativeChatViewedImage
  fontScale: number
  onLongPress?: () => void
  allowRemote?: boolean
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
          />
        )}
      />
    )
  }
  return <ImageAttachmentContent block={block} fontScale={fontScale} onLongPress={onLongPress} />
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
  onLongPress
}: {
  block: NativeChatViewedImage
  fontScale: number
  onLongPress?: () => void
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
  const fileRef = nonImageFileRef(direct)
  const renderable =
    !fileRef && isRenderableImageUri(direct) && direct !== failedDirect ? direct : null
  const hostPath =
    !fileRef && !renderable && imageSource && block.path && !isRenderableImageUri(block.path)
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
      const file = await readHostChatImage(imageSource, hostPath, unmounted.signal)
      const fileFailed = file === null
      const uri =
        fileFailed && fallbackPath
          ? await readHostChatImage(imageSource, fallbackPath, unmounted.signal)
          : file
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
  if (fileRef) {
    return <SentFileRef path={fileRef} />
  }
  // Never the host's path (another person's folders on a shared agent): the desktop's label.
  const placeholder = `🖼 ${block.path ? mobileNativeChatImageLabel(block, t) : label}`
  if (hostPath && !read) {
    if (round === 0) {
      return <View ref={thumb} style={styles.imageThumb} accessibilityLabel={label} />
    }
    // A retry keeps the row's place and says it is working; the read can wait up to 15 s.
    const loading = t('chat.nativeChatProse.imageLoading', 'Loading image…')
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
        <Text style={[styles.imageRetry, { fontSize: typography.metaSize * fontScale }]}>
          {loading}
        </Text>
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
        <Text style={[styles.imageRetry, { fontSize: typography.metaSize * fontScale }]}>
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

  const caption = shortAttachmentDisplayName(block.path ?? block.url)
  const image = (
    <Pressable
      ref={thumb}
      style={({ pressed }) => pressed && pressedStyle}
      onPress={() => openImage?.(viewed)}
      onLongPress={onLongPress}
      accessibilityRole="imagebutton"
      accessibilityLabel={label}
      accessibilityHint={t('chat.nativeChatProse.openImageHint', 'Opens the image full size')}
    >
      <Image source={{ uri }} style={styles.imageThumb} resizeMode="contain" onError={onError} />
    </Pressable>
  )
  return caption ? (
    <View style={styles.imageWithCaption}>
      {image}
      <Text style={styles.imageCaption} numberOfLines={1}>
        {caption}
      </Text>
    </View>
  ) : (
    image
  )
}
