import { Text, View } from 'react-native'
import type { NativeChatMessage } from '../../../../../../src/shared/native-chat/native-chat-types'
import { agentMessageHeading } from '../../../../../../src/shared/agent-session/view/messages/agent-message-presentation'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { spacing } from '../../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../../theme/themed-styles'
import type { useNativeChatProseText } from '../../preferences/native-chat-text-settings'
import { MobileNativeChatMarkdown } from '../message-content/MobileNativeChatMarkdown'
import { MobileNativeChatMessageTime } from '../messages/MobileNativeChatMessageTime'
import { mobileNativeChatDisplayCopyText } from '../messages/mobile-native-chat-display-copy'
import { chatRowType } from '../messages/mobile-native-chat-message-styles'
import { mobileAgentMessageLead } from './mobile-agent-message-row-labels'

/** The earlier rows an agent message row stands for, in its sheet; they draw nowhere else. */
export function MobileMergedAgentMessages({
  merged,
  newerLead,
  prose,
  fontScale,
  onLongPress
}: {
  merged: readonly NativeChatMessage[]
  newerLead: string
  prose: ReturnType<typeof useNativeChatProseText>
  fontScale: number
  onLongPress?: () => void
}): React.JSX.Element {
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  return (
    <>
      {merged.map((earlier) => {
        const heading = earlier.from && agentMessageHeading(earlier.from, earlier)
        const text = mobileNativeChatDisplayCopyText(earlier)
        return (
          <View key={earlier.id} style={styles.entry}>
            <View style={styles.meta}>
              {heading && mobileAgentMessageLead(heading, t) !== newerLead ? (
                <Text style={[styles.words, chatRowType(fontScale)]}>
                  {mobileAgentMessageLead(heading, t, true)}
                </Text>
              ) : null}
              {earlier.agentStartItems?.length ? (
                <Text style={[styles.words, chatRowType(fontScale)]}>
                  {`${t('chat.agentMessage.row.forItems', 'for')} ${earlier.agentStartItems
                    .map((item) => item.title)
                    .join(', ')}`}
                </Text>
              ) : null}
              <MobileNativeChatMessageTime timestamp={earlier.timestamp} fontScale={fontScale} />
            </View>
            {text.trim() ? (
              <MobileNativeChatMarkdown
                content={text}
                rangeSelectable
                {...prose}
                onLongPress={onLongPress}
              />
            ) : null}
          </View>
        )
      })}
    </>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  entry: { gap: spacing.xs },
  meta: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs },
  words: { color: colors.textMuted, flexShrink: 1 }
}))
