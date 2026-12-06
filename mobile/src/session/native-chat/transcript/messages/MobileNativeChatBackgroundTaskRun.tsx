import type { NativeChatBackgroundTaskBlock } from '../../../../../../src/shared/native-chat/native-chat-types'
import { nativeChatBackgroundTaskRun } from '../../../../../../src/shared/native-chat/transcript/turns/native-chat-background-task-run'
import { AGENT_STATE_DOT_SIZE, AgentStateDot } from '../../../../agents/presentation/AgentStateDot'
import { INLINE_TEXT_SELECTION } from '../../../../platform/text-selection/inline-text-selection'
import { View } from '../../../../ui/primitives'
import { Text } from '../../../../ui/components/Text'
import { useUiColors } from '../../../../ui/theme/use-ui-colors'
import { mobileBackgroundTaskSay } from '../../input/tasks/mobile-background-task-copy'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { BackgroundTaskKindIcon } from '../../input/tasks/MobileNativeChatBackgroundTasks'
import { zoomedText } from './mobile-native-chat-message-styles'

const ICON_SIZE = 16

export function MobileNativeChatBackgroundTaskRun({
  block,
  fontScale
}: {
  block: NativeChatBackgroundTaskBlock
  fontScale: number
}): React.JSX.Element {
  const colors = useUiColors()
  const t = useMobileTranslation()
  const row = nativeChatBackgroundTaskRun(block, mobileBackgroundTaskSay(t))
  const meta = zoomedText('caption', fontScale)
  const failed = row.dotState === 'failed'
  // Lines up under the label, past the icon and the dot.
  const indent = { paddingLeft: ICON_SIZE * fontScale + AGENT_STATE_DOT_SIZE + 2 * 8 }
  return (
    <View testID="background-task-run" className="py-1">
      <View className="min-h-8 flex-row items-center gap-2">
        {/* Faint for every kind, as on desktop: a settled monitor must not look live. */}
        <BackgroundTaskKindIcon
          kind={row.kind}
          size={ICON_SIZE * fontScale}
          color={colors.mutedForeground}
        />
        <AgentStateDot state={row.dotState} />
        <Text
          selectable={INLINE_TEXT_SELECTION}
          variant="subhead"
          className="shrink"
          style={zoomedText('subhead', fontScale)}
          numberOfLines={1}
        >
          {row.label}
        </Text>
        <Text
          selectable={INLINE_TEXT_SELECTION}
          variant="caption"
          tone="muted"
          className="ml-auto shrink-0"
          style={meta}
        >
          {row.status}
        </Text>
      </View>
      {row.sentence === null ? null : (
        <Text
          selectable={INLINE_TEXT_SELECTION}
          variant="caption"
          tone={failed ? 'danger' : 'muted'}
          style={[meta, indent]}
        >
          {row.sentence}
        </Text>
      )}
      {row.commandOutputLastLine ? (
        // Captured stdout: its last line, where the result or error is; desktop holds the rest.
        <Text
          selectable={INLINE_TEXT_SELECTION}
          variant="mono"
          tone={failed ? 'danger' : 'muted'}
          style={[zoomedText('mono', fontScale), indent]}
          numberOfLines={1}
        >
          {row.commandOutputLastLine}
        </Text>
      ) : null}
      {row.output === null ? null : (
        <Text
          selectable={INLINE_TEXT_SELECTION}
          variant="mono"
          tone="muted"
          style={[zoomedText('mono', fontScale), indent]}
          numberOfLines={1}
        >
          {row.output}
        </Text>
      )}
    </View>
  )
}
