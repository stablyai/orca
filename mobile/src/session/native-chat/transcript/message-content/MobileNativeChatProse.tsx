import { useNativeChatProseText } from '../../preferences/native-chat-text-settings'
import { mobileNativeChatMarkdownImageBlock } from './mobile-native-chat-markdown-image-block'
import { useCallback } from 'react'
import { Text } from 'react-native'
import { INLINE_TEXT_SELECTION } from '../../../../platform/text-selection/inline-text-selection'
import { MobileNativeChatMarkdown } from './MobileNativeChatMarkdown'
import { MobileMarkdownRemoteImageGate } from '../../../../components/markdown/blocks/MobileMarkdownRemoteImageGate'
import { classifyRemoteChatImageUrl } from '../../../../../../src/shared/native-chat/media/remote-chat-image-url'
import {
  isImageRefBlock,
  isTextBlock,
  type NativeChatBlock,
  type NativeChatMessage
} from '../../../../../../src/shared/native-chat/native-chat-types'
import { isAgentSessionHostStatusPresentation } from '../../../../../../src/shared/agent-session/view/agent-session-host-status-rows'
import { withoutPendingCodexAutomationCard } from '../../../../../../src/shared/agent-session/view/messages/codex-automation-cards'
import { withoutPendingNativeChatVisualDirectiveTail } from '../../../../../../src/shared/native-chat/visuals/native-chat-visual-directive'
import { stripNativeChatAttachmentTokens } from '../../../../../../src/shared/native-chat/attachments/native-chat-text-attachment-references'
import { MobileNativeChatMarkdownRowKeyContext } from '../viewport/mobile-native-chat-disclosure-store'
import { ImageAttachment } from './MobileNativeChatImageAttachment'
import { scaledType, stylesSheet } from '../messages/mobile-native-chat-message-styles'
import { chatReadingSize } from '../../../../theme/chat-reading-size'
import type { MobileNativeChatVisualRender } from '../../visual/mobile-native-chat-visual-context'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { nativeChatHostStatusCopy } from '../notices/native-chat-notice-copy'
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
  sourceOffset,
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
  /** Character offset of this text block within the flattened message text (user messages only). */
  sourceOffset?: number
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
      const reading = chatReadingSize()
      return (
        <Text
          selectable={INLINE_TEXT_SELECTION}
          style={[
            styles.hostNotice,
            scaledType(reading.body, fontScale, reading.leading - reading.body),
            block.tone === 'warning' && { color: colors.statusAmberText }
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
          sourceOffset={sourceOffset}
          // Where text selection is inline, long-press opens the message's menu instead, so it can't select.
          rangeSelectable={!(INLINE_TEXT_SELECTION && onLongPress)}
          {...prose}
          onLongPress={onLongPress}
          renderImage={renderImage}
        />
      ) : null
    }
    const shownText = growing || revealing ? withoutPendingCodexAutomationCard(text) : text
    return (
      <MobileNativeChatMarkdownRowKeyContext.Provider value={rowKey}>
        <MobileNativeChatMarkdown
          content={
            renderVisual && (growing || revealing)
              ? withoutPendingNativeChatVisualDirectiveTail(shownText)
              : shownText
          }
          growing={growing || revealing}
          streaming={growing || revealing}
          fadeWords
          renderVisual={renderVisual}
          tone="reply"
          // Where text selection is inline, long-press opens the message's menu instead, so it can't select.
          rangeSelectable={!(INLINE_TEXT_SELECTION && onLongPress)}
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
