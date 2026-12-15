import { mobileNativeChatImageLabel } from '../transcript/message-content/mobile-native-chat-image-label'
import { pressedStyle } from '../../../theme/mobile-theme'
import { useThemedStyles } from '../../../theme/themed-styles'
import { useMobileTranslation } from '../../../i18n/use-mobile-translation'
import { useContext, useEffect, useMemo, useRef, useState } from 'react'
import { ActivityIndicator, Image, Platform, Pressable, Text, View } from 'react-native'
import type { NativeChatImageRefBlock } from '../../../../../src/shared/native-chat/native-chat-types'
import { MobileNativeChatRowOverlaysContext } from '../transcript/message-actions/mobile-native-chat-row-overlays'
import { isRenderableImageUri, readHostChatImage } from './mobile-native-chat-image-preview'
import { stylesSheet, TEXT_SIZE } from '../transcript/messages/mobile-native-chat-message-styles'

import { classifyRemoteImageRefBlock } from '../../../../../src/shared/native-chat/media/remote-chat-image-url'
import { MobileMarkdownRemoteImageGate } from '../../../components/markdown/blocks/MobileMarkdownRemoteImageGate'

type MobileNativeChatImageAttachmentProps = {
  block: NativeChatImageRefBlock
  fontScale: number
  compact?: boolean
  onLongPress?: () => void
  allowRemote?: boolean
}

export function MobileNativeChatImageAttachment({
  allowRemote = false,
  ...props
}: MobileNativeChatImageAttachmentProps): React.JSX.Element {
  const remote = !allowRemote ? classifyRemoteImageRefBlock(props.block) : null
  return remote ? (
    <MobileMarkdownRemoteImageGate
      key={remote.url}
      remote={remote}
      alt={props.block.alt}
      renderLoaded={() => (
        <MobileNativeChatImageAttachmentContent
          {...props}
          block={{ ...props.block, url: remote.url }}
        />
      )}
    />
  ) : (
    <MobileNativeChatImageAttachmentContent {...props} />
  )
}

function MobileNativeChatImageAttachmentContent({
  block,
  fontScale,
  compact = false,
  onLongPress
}: MobileNativeChatImageAttachmentProps): React.JSX.Element {
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const { openImage, imageSource } = useContext(MobileNativeChatRowOverlaysContext)
  const client = imageSource?.client
  const worktreeId = imageSource?.worktreeId
  const path = block.path
  const directUri = isRenderableImageUri(block.url)
    ? block.url
    : isRenderableImageUri(path)
      ? path
      : null
  const readable = !!client && !!path && !isRenderableImageUri(path) && !!worktreeId
  const [round, setRound] = useState(0)
  const [showSpinner, setShowSpinner] = useState(false)
  const source = useMemo(
    () => ({ imageSource, client, worktreeId, path, directUri }),
    [imageSource, client, worktreeId, path, directUri]
  )
  const [failedDirectSource, setFailedDirectSource] = useState<typeof source | null>(null)
  const usableDirectUri = failedDirectSource === source ? null : directUri
  const owner = useMemo(() => ({ source, round }), [source, round])
  const activeOwner = useRef<typeof owner | null>(owner)
  const [failedOwner, setFailedOwner] = useState<typeof owner | null>(null)
  const [preview, setPreview] = useState<{
    owner: typeof owner
    uri: string | null
  } | null>(null)
  const current = preview?.owner === owner ? preview : null

  useEffect(() => {
    activeOwner.current = owner
    return () => {
      activeOwner.current = null
    }
  }, [owner])

  useEffect(() => {
    if (usableDirectUri || !client || !imageSource || !path || !readable) {
      return
    }
    const generation = client.getGeneration?.() ?? 0
    const unmounted = new AbortController()
    setShowSpinner(false)
    const timer = setTimeout(() => {
      if (!unmounted.signal.aborted) {
        setShowSpinner(true)
      }
    }, 200)
    void readHostChatImage(imageSource, path, unmounted.signal).then((uri) => {
      clearTimeout(timer)
      if (!unmounted.signal.aborted) {
        setPreview({ owner, uri: (client.getGeneration?.() ?? 0) === generation ? uri : null })
      }
    })
    return () => {
      unmounted.abort()
      clearTimeout(timer)
    }
  }, [client, path, usableDirectUri, owner, readable, imageSource])

  const uri = usableDirectUri ?? current?.uri
  const label = block.alt?.trim() || t('chat.nativeChatProse.attachedImage', 'Attached image')
  if (uri && failedOwner !== owner) {
    return (
      <Pressable
        style={({ pressed }) => pressed && pressedStyle}
        onPress={() => openImage?.({ uri, label })}
        onLongPress={onLongPress}
        accessibilityRole={Platform.OS === 'web' ? 'button' : 'imagebutton'}
        accessibilityLabel={label}
        accessibilityHint={t('chat.nativeChatProse.openImageHint', 'Opens the image full size')}
      >
        <Image
          key={`${round}:${usableDirectUri ? 'direct' : 'stored'}`}
          source={{ uri }}
          style={[styles.imageThumb, compact && styles.imageCompactThumb]}
          resizeMode={compact ? 'cover' : 'contain'}
          onError={() => {
            if (activeOwner.current !== owner) {
              return
            }
            if (usableDirectUri && readable) {
              setFailedDirectSource(source)
            } else {
              setFailedOwner(owner)
            }
          }}
        />
      </Pressable>
    )
  }
  if (readable && !current && !usableDirectUri) {
    return (
      <View
        style={[styles.imageThumb, compact && styles.imageCompactThumb, styles.imageLoading]}
        accessibilityLabel={t('chat.nativeChatProse.loadingImage', 'Loading image')}
      >
        {showSpinner ? <ActivityIndicator /> : null}
      </View>
    )
  }
  if (readable || directUri) {
    return (
      <Pressable
        style={({ pressed }) => [
          compact && styles.imageThumb,
          compact && styles.imageCompactThumb,
          compact && styles.imageLoading,
          pressed && pressedStyle
        ]}
        accessibilityRole="button"
        accessibilityLabel={`${label}. ${t('chat.nativeChatProse.imageUnavailable', 'Image unavailable')}`}
        accessibilityHint={t('chat.nativeChatProse.retryImageHint', 'Tries to load it again')}
        onLongPress={onLongPress}
        onPress={() => {
          setRound((value) => value + 1)
        }}
      >
        <Text
          style={[
            styles.imageRef,
            compact ? styles.imageRetryText : { fontSize: TEXT_SIZE * fontScale }
          ]}
          numberOfLines={compact ? 1 : undefined}
        >
          {compact
            ? t('common.retry', 'Retry')
            : `${label}\n${t('chat.nativeChatProse.retryImage', 'Image unavailable — tap to retry')}`}
        </Text>
      </Pressable>
    )
  }
  return (
    <Text style={[styles.imageRef, { fontSize: TEXT_SIZE * fontScale }]}>
      🖼 {mobileNativeChatImageLabel(block, t)}
    </Text>
  )
}
