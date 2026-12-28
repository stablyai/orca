import { createContext, useContext, type ComponentProps } from 'react'
import { Text } from 'react-native'
import { quietBotAnswerBlocks } from '../../../../../../src/shared/bot-quiet-result'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { useNativeChatProseText } from '../../preferences/native-chat-text-settings'
import { useMobileNativeChatBotAnswers } from '../../mobile-native-chat-bot-identity'
import { stylesSheet } from '../messages/mobile-native-chat-message-styles'
import { MobileModMessageSite } from '../../mods/MobileModMessageSite'
import { MobileNativeChatPacedProse } from './MobileNativeChatPacedProse'
import { chatReadingSize } from '../../../../theme/chat-reading-size'
import { useThemedStyles } from '../../../../theme/themed-styles'

/** Whether an automation's row opened the row's turn, and whether the turn said or did something
 *  others see; either already accounts for a quiet result. */
export const MobileNativeChatQuietTurnContext = createContext({
  inAutomationTurn: false,
  inActingTurn: false
})

/** An agent row's prose; a quiet result shows as a line, not its marker, as on the desktop. */
export function MobileNativeChatAnswerProse({
  blocks,
  fontScale,
  ...prose
}: ComponentProps<typeof MobileNativeChatPacedProse> & { fontScale: number }): React.JSX.Element {
  const botAnswers = useMobileNativeChatBotAnswers()
  const quietTurn = useContext(MobileNativeChatQuietTurnContext)
  // Paced prose is an assistant's own reply; another agent's message draws as its card.
  const answer = prose.paced
    ? quietBotAnswerBlocks(blocks, {
        botAnswer: botAnswers,
        streaming: prose.growingBlock !== undefined,
        ...quietTurn
      })
    : { blocks, nothingToReport: false }
  return (
    <>
      <MobileModMessageSite
        messageId={prose.rowKey}
        blocks={answer.blocks}
        settled={prose.paced && prose.growingBlock === undefined}
      >
        {(shown) => <MobileNativeChatPacedProse {...prose} blocks={shown} />}
      </MobileModMessageSite>
      {answer.nothingToReport ? <NothingToReport fontScale={fontScale} /> : null}
    </>
  )
}

/** Its own component, so only a row that shows it listens to the text settings. */
function NothingToReport({ fontScale }: { fontScale: number }): React.JSX.Element {
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const { body, leading } = chatReadingSize()
  const { lineSpacing } = useNativeChatProseText(fontScale)
  return (
    <Text
      style={[
        styles.hostNotice,
        { fontSize: body * fontScale, lineHeight: leading * fontScale * lineSpacing }
      ]}
    >
      {t('bots.chat.nothingToReport', 'Nothing to report')}
    </Text>
  )
}
