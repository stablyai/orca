import { useState } from 'react'
import { View } from '../../../../ui/primitives'
import { Text } from '../../../../ui/components/Text'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { INLINE_TEXT_SELECTION } from '../../../../platform/text-selection/inline-text-selection'
import { zoomedText } from '../messages/mobile-native-chat-message-styles'
import { MobileNativeChatNoticeDisclosure } from './MobileNativeChatNoticeDisclosure'

export function MobileNativeChatGoalCheckNotice({
  text,
  fontScale,
  onLongPress
}: {
  text: string
  fontScale: number
  onLongPress?: () => void
}): React.JSX.Element {
  const t = useMobileTranslation()
  const [expanded, setExpanded] = useState(false)
  const newline = text.indexOf('\n')
  return (
    <View>
      <MobileNativeChatNoticeDisclosure
        summary={t('chat.goal.checks', '{{count}} checks', {
          count: Number(text.slice(0, newline)),
          defaultValue_one: '{{count}} check'
        })}
        expanded={expanded}
        fontScale={fontScale}
        onPress={() => setExpanded((open) => !open)}
        onLongPress={onLongPress}
      />
      {expanded ? (
        <Text
          selectable={INLINE_TEXT_SELECTION}
          variant="body"
          tone="muted"
          style={zoomedText('body', fontScale)}
        >
          {text.slice(newline + 1)}
        </Text>
      ) : null}
    </View>
  )
}
