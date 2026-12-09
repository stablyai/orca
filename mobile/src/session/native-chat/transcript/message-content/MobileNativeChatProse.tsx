import { useNativeChatMarkdownImageSize } from '../../preferences/native-chat-markdown-image-size'
import { useNativeChatProseText } from '../../preferences/native-chat-text-settings'
import { mobileNativeChatImageLabel } from './mobile-native-chat-image-label'
import { mobileNativeChatMarkdownImageBlock } from './mobile-native-chat-markdown-image-block'
import { useCallback, useContext, useEffect, useState } from 'react'
import { Image, Pressable, Text, View } from 'react-native'
import { INLINE_TEXT_SELECTION } from '../../../../platform/text-selection/inline-text-selection'
import { MobileNativeChatMarkdown } from './MobileNativeChatMarkdown'
import { MobileMarkdownRemoteImageGate } from '../../../../components/markdown/blocks/MobileMarkdownRemoteImageGate'
import {
  classifyRemoteChatImageUrl,
  classifyRemoteImageRefBlock
} from '../../../../../../src/shared/native-chat/media/remote-chat-image-url'
import {
  isImageRefBlock,
  isTextBlock,
  type NativeChatBlock,
  type NativeChatImageRefBlock,
  type NativeChatMessage
} from '../../../../../../src/shared/native-chat/native-chat-types'
import { isAgentSessionHostStatusPresentation } from '../../../../../../src/shared/agent-session/view/agent-session-host-status-rows'
import { nativeChatMarkdownImageFrame } from '../../../../../../src/shared/native-chat/settings/native-chat-markdown-image-size'
import { withoutPendingNativeChatVisualDirectiveTail } from '../../../../../../src/shared/native-chat/visuals/native-chat-visual-directive'
import { stripNativeChatAttachmentTokens } from '../../../../../../src/shared/native-chat/attachments/native-chat-text-attachment-references'
import { MobileNativeChatRowOverlaysContext } from '../message-actions/mobile-native-chat-row-overlays'
import { MobileNativeChatMarkdownRowKeyContext } from '../viewport/mobile-native-chat-disclosure-store'
import {
  isRenderableImageUri,
  readHostChatImage,
  type MobileNativeChatImageSource
} from '../../visual/mobile-native-chat-image-preview'
import { scaledType, stylesSheet, TEXT_SIZE } from '../messages/mobile-native-chat-message-styles'
import type { MobileNativeChatVisualRender } from '../../visual/mobile-native-chat-visual-context'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { nativeChatHostStatusCopy } from '../notices/native-chat-notice-copy'
import { pressedStyle } from '../../../../theme/mobile-theme'
import { useThemedStyles } from '../../../../theme/themed-styles'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'

/** A user message's text as Prose draws it: a Slack message's drawn form in place of the readable
 *  text the message keeps for copy, without attachment tokens already shown as actions. */
export function userProseText(
  message: Pick<NativeChatMessage, 'drawnMarkdown'>,
  text: string
): { text: string; slackMentions?: true } {
  return message.drawnMarkdown === undefined
    ? { text: stripNativeChatAttachmentTokens(text) }
    : { text: stripNativeChatAttachmentTokens(message.drawnMarkdown), slackMentions: true }
}

export function Prose({
  rowKey,
  block,
  text,
  slackMentions = false,
  userMessage,
  fontScale,
  onLongPress,
  renderVisual,
  growing = false,
  revealing = false
}: {
  /** The transcript row, so a code block's wrap choice outlives the row's mount. */
  rowKey?: string
  block: NativeChatBlock
  text: string
  /** `text` is a Slack message's drawn form: its mention links draw as mentions. */
  slackMentions?: boolean
  userMessage?: boolean
  fontScale: number
  /** Assistant prose of a structured chat only. */
  renderVisual?: MobileNativeChatVisualRender
  /** The reply may still be growing: a directive still being typed at its tail is held back. */
  growing?: boolean
  revealing?: boolean
  /** Android only: routes a long press on a link span to the row's actions sheet. */
  onLongPress?: () => void
}): React.JSX.Element | null {
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const prose = useNativeChatProseText(fontScale, userMessage === true)
  const renderImage = useCallback(
    (href: string, alt: string): React.ReactNode => {
      const remote = classifyRemoteChatImageUrl(href)
      if (remote) {
        const block =
          remote.kind === 'https' ? mobileNativeChatMarkdownImageBlock(remote.url, alt) : null
        // Preserve plain-link fallback for unsupported HTTPS formats (e.g. SVG) that cannot render natively.
        if (remote.kind === 'https' && !block) {
          return null
        }
        return (
          <MobileMarkdownRemoteImageGate
            key={remote.url}
            remote={remote}
            alt={alt}
            renderLoaded={() =>
              block ? (
                <ImageAttachment
                  block={block}
                  fontScale={fontScale}
                  onLongPress={onLongPress}
                  allowRemote
                />
              ) : null
            }
          />
        )
      }
      const image = mobileNativeChatMarkdownImageBlock(href, alt)
      return image ? (
        <ImageAttachment block={image} fontScale={fontScale} onLongPress={onLongPress} />
      ) : null
    },
    [fontScale, onLongPress]
  )
  if (isTextBlock(block)) {
    if (isAgentSessionHostStatusPresentation(block.presentation)) {
      return (
        <Text
          selectable={INLINE_TEXT_SELECTION}
          style={[
            styles.hostNotice,
            scaledType(TEXT_SIZE, fontScale),
            block.tone === 'warning' && { color: colors.statusAmber }
          ]}
        >
          {nativeChatHostStatusCopy(t)[block.presentation]}
        </Text>
      )
    }
    if (userMessage) {
      return text ? (
        <MobileNativeChatMarkdown
          content={text}
          tone="userMessage"
          slackMentions={slackMentions}
          rangeSelectable
          {...prose}
          onLongPress={onLongPress}
          renderImage={renderImage}
        />
      ) : null
    }
    return (
      <MobileNativeChatMarkdownRowKeyContext.Provider value={rowKey}>
        <MobileNativeChatMarkdown
          content={
            renderVisual && (growing || revealing)
              ? withoutPendingNativeChatVisualDirectiveTail(text)
              : text
          }
          growing={growing || revealing}
          streaming={growing || revealing}
          renderVisual={renderVisual}
          tone="reply"
          rangeSelectable
          {...prose}
          onLongPress={onLongPress}
          renderImage={renderImage}
        />
      </MobileNativeChatMarkdownRowKeyContext.Provider>
    )
  }
  if (isImageRefBlock(block)) {
    return <ImageAttachment block={block} fontScale={fontScale} onLongPress={onLongPress} />
  }
  return null
}

// Host paths cannot load on the phone; the chat's host reads them, and a refused read stays a placeholder.
function ImageAttachment({
  block,
  fontScale,
  onLongPress,
  allowRemote = false
}: {
  block: NativeChatImageRefBlock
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

function ImageAttachmentContent({
  block,
  fontScale,
  onLongPress
}: {
  block: NativeChatImageRefBlock
  fontScale: number
  onLongPress?: () => void
}): React.JSX.Element {
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const { openImage, imageSource } = useContext(MobileNativeChatRowOverlaysContext)
  const direct = block.url ?? block.path
  const renderable = isRenderableImageUri(direct) ? direct : null
  const hostPath = !renderable && imageSource && block.path ? block.path : null
  const [hostRead, setHostRead] = useState<{
    source: MobileNativeChatImageSource
    path: string
    uri: string | null
  } | null>(null)
  const imageSize = useNativeChatMarkdownImageSize()
  const sourceKey = block.url ?? block.path ?? ''
  const [aspectState, setAspectState] = useState<{ key: string; aspect: number | null }>({
    key: sourceKey,
    aspect: null
  })
  const frame = nativeChatMarkdownImageFrame(
    imageSize,
    aspectState.key === sourceKey ? aspectState.aspect : null
  )
  useEffect(() => {
    if (!imageSource || !hostPath) {
      return
    }
    const unmounted = new AbortController()
    void readHostChatImage(imageSource, hostPath, unmounted.signal).then((uri) => {
      if (!unmounted.signal.aborted) {
        setHostRead({ source: imageSource, path: hostPath, uri })
      }
    })
    return () => unmounted.abort()
  }, [imageSource, hostPath])
  const read =
    hostPath && hostRead?.path === hostPath && hostRead.source === imageSource ? hostRead : null
  const uri = renderable ?? read?.uri
  const label = block.alt ?? t('chat.nativeChatProse.attachedImage', 'Attached image')
  if (hostPath && !read) {
    return <View style={[styles.imageChrome, frame]} accessibilityLabel={label} />
  }
  if (!uri) {
    // Never the host's path (another person's folders on a shared agent): the desktop's label.
    return (
      <Text style={[styles.imageRef, { fontSize: TEXT_SIZE * fontScale }]}>
        🖼 {mobileNativeChatImageLabel(block, t)}
      </Text>
    )
  }
  return (
    <Pressable
      style={({ pressed }) => pressed && pressedStyle}
      onPress={() => openImage?.({ uri, label })}
      onLongPress={onLongPress}
      accessibilityRole="imagebutton"
      accessibilityLabel={label}
      accessibilityHint={t('chat.nativeChatProse.openImageHint', 'Opens the image full size')}
    >
      <Image
        source={{ uri }}
        style={[styles.imageChrome, frame]}
        resizeMode="contain"
        onLoad={({ nativeEvent }) => {
          if (nativeEvent.source.width > 0 && nativeEvent.source.height > 0) {
            setAspectState({
              key: sourceKey,
              aspect: nativeEvent.source.width / nativeEvent.source.height
            })
          }
        }}
      />
    </Pressable>
  )
}
