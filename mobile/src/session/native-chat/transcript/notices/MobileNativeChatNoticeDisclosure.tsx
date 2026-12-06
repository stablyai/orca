import { ChevronRight } from 'lucide-react-native'
import { INLINE_TEXT_SELECTION } from '../../../../platform/text-selection/inline-text-selection'
import { transcriptPressed, zoomedText } from '../messages/mobile-native-chat-message-styles'
import { Pressable, View } from '../../../../ui/primitives'
import { Text } from '../../../../ui/components/Text'
import { ICON_STROKE } from '../../../../ui/icon'
import { useUiColors } from '../../../../ui/theme/use-ui-colors'

const CARET_OPEN = { transform: [{ rotate: '90deg' }] } as const

/** A notice's one-line summary that opens its details. */
export function MobileNativeChatNoticeDisclosure({
  summary,
  expanded,
  fontScale,
  onPress,
  onLongPress
}: {
  summary: string
  expanded: boolean
  fontScale: number
  onPress: () => void
  onLongPress?: () => void
}): React.JSX.Element {
  const colors = useUiColors()
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={summary}
      aria-expanded={expanded}
      onPress={onPress}
      onLongPress={onLongPress}
      className="flex-row items-center gap-2 py-2"
      style={({ pressed }) => pressed && transcriptPressed}
    >
      <Text
        selectable={INLINE_TEXT_SELECTION}
        numberOfLines={1}
        variant="body"
        tone="muted"
        className="flex-1"
        style={zoomedText('body', fontScale)}
      >
        {summary}
      </Text>
      <View style={expanded ? CARET_OPEN : undefined}>
        <ChevronRight
          size={20 * fontScale}
          color={colors.mutedForeground}
          strokeWidth={ICON_STROKE}
        />
      </View>
    </Pressable>
  )
}
