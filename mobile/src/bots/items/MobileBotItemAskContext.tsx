import { StyleSheet, View } from 'react-native'
import { MobileNativeChatMarkdown } from '../../session/native-chat/transcript/message-content/MobileNativeChatMarkdown'
import { LIST_ROW_PADDING } from '../../components/list/ListGroup'
import { spacing } from '../../theme/mobile-theme'
import { mobileBotItemCommentWords } from './MobileBotItemCommentAttachments'
import { useBotItemProse } from './bot-item-prose-scale'

/** The agent's words that lead to its question, as its comment shows them, over the card's question. */
export function MobileBotItemAskContext({ body }: { body: string }): React.JSX.Element | null {
  const prose = useBotItemProse()
  const words = mobileBotItemCommentWords({ text: body }).trim()
  if (!words) {
    return null
  }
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
