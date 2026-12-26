import { useContext, type ComponentProps, type ReactNode } from 'react'
import { Pressable, Text } from 'react-native'
import {
  isImageRefBlock,
  isTextBlock,
  type NativeChatBlock,
  type NativeChatMessage
} from '../../../../../../src/shared/native-chat/native-chat-types'
import { nativeChatReplyQuoteOf } from '../../../../../../src/shared/native-chat/input/quotes/native-chat-reply-quote'
import { deriveNativeChatRowContent } from '../../../../../../src/shared/native-chat/transcript/row-content/native-chat-row-content'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { useThemedStyles } from '../../../../theme/themed-styles'
import { MobileNativeChatUserMessageFold } from '../message-content/MobileNativeChatUserMessageFold'
import { MobileNativeChatReplySourceContext } from '../message-actions/mobile-native-chat-reply-source'
import { typography } from '../../../../theme/mobile-theme'
import { useNativeChatProseText } from '../../preferences/native-chat-text-settings'
import { stylesSheet } from './mobile-native-chat-message-styles'

export function MobileNativeChatUserProse({
  message,
  blocks,
  draw,
  onLongPress,
  fontScale,
  ...fold
}: Omit<ComponentProps<typeof MobileNativeChatUserMessageFold>, 'children' | 'text'> & {
  message: NativeChatMessage
  blocks: NativeChatBlock[]
  draw: (block: NativeChatBlock, index: number, text: string) => ReactNode
  onLongPress?: () => void
}): React.JSX.Element {
  const t = useMobileTranslation()
  const styles = useThemedStyles(stylesSheet)
  const { textScale } = useNativeChatProseText(fontScale, true)
  const quoteSize = { fontSize: typography.metaSize * textScale }
  const jump = useContext(MobileNativeChatReplySourceContext)
  const firstText = jump && !message.drawnMarkdown ? blocks.find(isTextBlock) : undefined
  const quote = firstText && nativeChatReplyQuoteOf(firstText.text)
  return (
    <>
      {blocks.filter(isImageRefBlock).map((block, index) => draw(block, index, ''))}
      {quote && firstText && jump ? (
        <Pressable
          accessibilityRole="button"
          accessibilityHint={t(
            'components.native-chat.reply.showOriginal',
            'Show the original message'
          )}
          onPress={() => jump(message.id, quote, message.replySourceMessageId)}
          onLongPress={onLongPress}
          style={styles.replyQuote}
        >
          <Text numberOfLines={1} style={[styles.replyQuoteLabel, quoteSize]}>
            {quote.author === 'user'
              ? t('components.native-chat.reply.repliedToYou', 'Replied to your message')
              : t('components.native-chat.reply.repliedTo', 'Replied to {{name}}', {
                  name: quote.label
                })}
          </Text>
          <Text numberOfLines={2} style={[styles.replyQuoteExcerpt, quoteSize]}>
            {quote.excerpt.replace(/\s+/g, ' ')}
          </Text>
        </Pressable>
      ) : null}
      <MobileNativeChatUserMessageFold
        {...fold}
        fontScale={fontScale}
        text={quote ? quote.rest : deriveNativeChatRowContent(message.blocks).markdown}
      >
        {blocks
          .filter((block) => !isImageRefBlock(block))
          .map((block, index) =>
            draw(
              block,
              index,
              quote && block === firstText ? quote.rest : isTextBlock(block) ? block.text : ''
            )
          )}
      </MobileNativeChatUserMessageFold>
    </>
  )
}
