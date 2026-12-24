import { useContext } from 'react'
import { Pressable, Text } from 'react-native'
import { ArrowUpRight } from 'lucide-react-native'
import type {
  AgentMessageSender,
  AgentMessageSource
} from '../../../../../../src/shared/agent-session/journal/agent-session-message-source'
import { agentMessageSenderCanOpen } from '../../../../../../src/shared/agent-session/view/messages/agent-message-presentation'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { pressedStyle, spacing } from '../../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../../theme/themed-styles'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'
import { chatMetaType } from '../messages/mobile-native-chat-message-styles'
import {
  MobileAgentMessageOpenContext,
  useMobileAgentMessageName
} from './mobile-agent-message-context'

/** Opens the sender's chat or terminal, where this phone can open one. */
export function MobileAgentMessageOpenSender({
  from,
  sender,
  unnamed,
  fontScale,
  dispatchId,
  recipient = false,
  close
}: {
  from: AgentMessageSource
  sender: AgentMessageSender
  unnamed: string
  fontScale: number
  dispatchId?: string
  /** The name stands alone for who received it; German says "an Eule". */
  recipient?: boolean
  /** The sheet it sits in, closed before the sender's chat opens. */
  close: (after?: () => void) => void
}): React.JSX.Element | null {
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const open = useContext(MobileAgentMessageOpenContext)
  const name = useMobileAgentMessageName(sender, dispatchId)
  if (!open || !agentMessageSenderCanOpen(sender)) {
    return null
  }
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={t('chat.agentMessage.open', 'Open {{name}}', {
        name: name ?? t('session.agentMessageAttribution.unnamedSender', 'an agent')
      })}
      onPress={() => close(() => open(from, sender))}
      style={({ pressed }) => [styles.named, pressed && pressedStyle]}
    >
      <Text numberOfLines={1} style={[styles.namedText, chatMetaType(fontScale)]}>
        {recipient
          ? t('chat.agentMessage.recipientName', '{{name}}', { name: name ?? unnamed })
          : (name ?? unnamed)}
      </Text>
      <ArrowUpRight size={14 * fontScale} color={colors.textPrimary} />
    </Pressable>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  named: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xxs,
    minWidth: 44,
    minHeight: 44,
    maxWidth: '100%'
  },
  namedText: { flexShrink: 1, color: colors.textPrimary }
}))
