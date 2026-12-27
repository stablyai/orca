// The phone's composer under-row Slack item ("#eng thread"); a press opens the chat's Slack sheet.
import { Pressable, Text, View } from 'react-native'
import { ChevronDown } from 'lucide-react-native'
import { MobileConnectorSourceIcon } from '../../../bots/connectors/MobileConnectorSourceIcon'
import { spacing } from '../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../theme/themed-styles'
import { useMobileColors } from '../../../theme/use-mobile-color-scheme'
import { useNativeChatFontScale } from '../preferences/native-chat-text-settings'
import { chatMetaType } from '../transcript/messages/mobile-native-chat-message-styles'
import { slackMirrorView } from '../../../../../src/shared/connectors/slack-mirror-state'
import { useMobileSlackMirrorContext } from './use-mobile-slack-mirror'
import { useMobileSlackMirrorCopy } from './mobile-slack-mirror-copy'

export function MobileSlackMirrorItem(): React.JSX.Element | null {
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const mirror = useMobileSlackMirrorContext()
  const say = useMobileSlackMirrorCopy()
  const type = chatMetaType(useNativeChatFontScale())
  if (!mirror) {
    return null
  }
  const view = slackMirrorView(mirror.link, mirror.botName)
  return (
    <Pressable
      onPress={mirror.openSheet}
      accessibilityRole="button"
      accessibilityLabel={say(view.label)}
      style={({ pressed }) => [styles.item, pressed && styles.pressed]}
      testID="native-chat-slack-mirror-item"
    >
      <View style={view.on ? undefined : styles.off}>
        <MobileConnectorSourceIcon source="slack" size={type.fontSize} />
      </View>
      <Text style={[styles.label, type]} numberOfLines={1}>
        {view.on ? say(view.short) : say(view.label)}
      </Text>
      <ChevronDown size={type.fontSize} color={colors.textMuted} />
    </Pressable>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  item: {
    flexDirection: 'row',
    alignItems: 'center',
    alignSelf: 'flex-start',
    gap: spacing.xs,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.xs
  },
  pressed: { opacity: 0.7 },
  off: { opacity: 0.6 },
  label: {
    flexShrink: 1,
    color: colors.textSecondary
  }
}))
