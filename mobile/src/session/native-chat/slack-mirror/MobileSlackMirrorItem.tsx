// The phone's composer under-row Slack item ("#eng thread"); a press opens the chat's Slack sheet.
import { ChevronDown } from 'lucide-react-native'
import { MobileConnectorSourceIcon } from '../../../bots/MobileConnectorSourceIcon'
import { Text } from '../../../ui/components/Text'
import { Icon } from '../../../ui/icon'
import { Pressable, View } from '../../../ui/primitives'
import { useUiColors } from '../../../ui/theme/use-ui-colors'
import { slackMirrorView } from '../../../../../src/shared/connectors/slack-mirror-state'
import { useMobileSlackMirrorContext } from './use-mobile-slack-mirror'
import { useMobileSlackMirrorCopy } from './mobile-slack-mirror-copy'

export function MobileSlackMirrorItem(): React.JSX.Element | null {
  const colors = useUiColors()
  const mirror = useMobileSlackMirrorContext()
  const say = useMobileSlackMirrorCopy()
  if (!mirror) {
    return null
  }
  const view = slackMirrorView(mirror.link, mirror.botName)
  return (
    <Pressable
      onPress={mirror.openSheet}
      accessibilityRole="button"
      accessibilityLabel={say(view.label)}
      className="flex-row items-center gap-1 self-start px-3 py-1 active:opacity-85"
      testID="native-chat-slack-mirror-item"
    >
      <View className={view.on ? undefined : 'opacity-60'}>
        <MobileConnectorSourceIcon source="slack" size={16} />
      </View>
      <Text variant="caption" tone="muted" numberOfLines={1} className="shrink">
        {view.on ? say(view.short) : say(view.label)}
      </Text>
      <Icon icon={ChevronDown} size={16} color={colors.mutedForeground} />
    </Pressable>
  )
}
