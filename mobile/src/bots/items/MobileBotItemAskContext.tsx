import { StyleSheet, View } from 'react-native'
import type { BotItemEvent } from '../../../../src/shared/bots/bot-items'
import { MobileNativeChatMarkdown } from '../../session/native-chat/transcript/message-content/MobileNativeChatMarkdown'
import { LIST_ROW_PADDING } from '../../components/list/ListGroup'
import { spacing } from '../../theme/mobile-theme'
import { mobileBotItemCommentWords } from './MobileBotItemCommentAttachments'
import { useBotItemProse } from './bot-item-prose-scale'

/** The agent's words that lead to its question, cleaned as its comment in the Activity cleans them (its
 *  images' markers out), or null when it has none. */
export function mobileBotItemAskContext(
  ask: { askId: string; shape: { body: string } } | null,
  events: readonly BotItemEvent[]
): React.JSX.Element | null {
  if (!ask) {
    return null
  }
  const data = events.find((event) => event.id === ask.askId)?.data ?? {}
  const words = mobileBotItemCommentWords({ ...data, text: ask.shape.body }).trim()
  return words ? <MobileBotItemAskContext words={words} /> : null
}

/** The agent's words that lead to its question, over the card's question. */
function MobileBotItemAskContext({ words }: { words: string }): React.JSX.Element {
  const prose = useBotItemProse()
  return (
    <View style={styles.context}>
      <MobileNativeChatMarkdown
        content={words}
        textScale={prose.textScale}
        lineSpacing={prose.lineSpacing}
        lineBreakStrategyIOS="hangul-word"
      />
    </View>
  )
}

const styles = StyleSheet.create({
  context: { paddingHorizontal: LIST_ROW_PADDING, paddingBottom: spacing.sm }
})
