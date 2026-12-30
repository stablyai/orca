import { useContext } from 'react'
import { View } from 'react-native'
import type { AutomationResultNote } from '../../../../../../src/shared/bots/automations/bot-automation-result-note'
import { sentPostAsker } from '../../../../../../src/shared/connectors/connector-message-asker-view'
import { MobileSourceCopyButton } from '../../../../components/code-presentation/MobileSourceCopyButton'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { useThemedStyles } from '../../../../theme/themed-styles'
import { Prose } from '../message-content/MobileNativeChatProse'
import { MobileNativeChatConnectorAskerTag } from '../messages/MobileNativeChatUserMessageMarks'
import { stylesSheet } from '../messages/mobile-native-chat-message-styles'
import { MobileNativeChatNoticeContext } from './mobile-native-chat-notice-context'

/** What the bot sent into this conversation from another chat, as its message; no turn here wrote it. */
export function MobileNativeChatSentPost({
  note,
  fontScale,
  onLongPress
}: {
  note: AutomationResultNote
  fontScale: number
  onLongPress?: () => void
}): React.JSX.Element {
  const t = useMobileTranslation()
  const styles = useThemedStyles(stylesSheet)
  const asker = sentPostAsker(note, useContext(MobileNativeChatNoticeContext).connectorAsker)
  return (
    <View>
      {asker ? <MobileNativeChatConnectorAskerTag asker={asker} fontScale={fontScale} /> : null}
      <Prose
        block={{ type: 'text', text: note.result }}
        text={note.result}
        fontScale={fontScale}
        onLongPress={onLongPress}
      />
      <View style={styles.metaActions}>
        <MobileSourceCopyButton
          text={note.result}
          chatAction
          accessibilityLabel={t('chat.message.copyMessage', 'Copy message')}
        />
      </View>
    </View>
  )
}
