import { useContext } from 'react'
import { ChevronRight } from 'lucide-react-native'
import { nativeChatReasoningDisclosureKey } from '../../../../../../src/shared/native-chat/transcript/row-content/native-chat-reasoning-row'
import { formatMobileNativeChatActiveTurnLabel } from './native-chat-turn-status-copy'
import { MobileNativeChatDivider } from '../MobileNativeChatDivider'
import { describeNativeChatActiveTurnLabel } from '../../../../../../src/shared/native-chat/transcript/turns/native-chat-turn-status'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { INLINE_TEXT_SELECTION } from '../../../../platform/text-selection/inline-text-selection'
import { Spinner } from '../../../../ui/components/Progress'
import { transcriptPressed } from './mobile-native-chat-message-styles'
import { Pressable, View } from '../../../../ui/primitives'
import { Text } from '../../../../ui/components/Text'
import { Icon } from '../../../../ui/icon'
import { useUiColors } from '../../../../ui/theme/use-ui-colors'
import { MobileNativeChatReasoningBody } from '../message-content/MobileNativeChatReasoningRow'
import { MobileNativeChatRowOverlaysContext } from '../message-actions/mobile-native-chat-row-overlays'
import type { MobileNativeChatLiveLine as LiveLine } from '../turn-state/use-mobile-native-chat-turn-disclosure'
import { useMobileRetryCountdownSeconds } from './use-mobile-retry-countdown-seconds'

// Keep the clock in the turn bar; the live line may disclose reasoning whose standalone row is hidden.
export function MobileNativeChatLiveLine({
  line,
  waitingOn,
  onToggleReasoning,
  fontScale
}: {
  line: LiveLine
  /** The chat's agent, named on the line until the turn's first output. */
  waitingOn: string | null
  onToggleReasoning: (key: string) => void
  fontScale: number
}): React.JSX.Element {
  const colors = useUiColors()
  const t = useMobileTranslation()
  const { reasoning, reasoningExpanded } = line
  const open = reasoning !== null && reasoningExpanded
  const waitingFor = line.awaitsAgent ? waitingOn : null
  const resolved = describeNativeChatActiveTurnLabel({ ...line, waitingFor })
  const retryAt = resolved.source === 'retry' ? resolved.retry.retryAt : undefined
  const remainingRetrySeconds = useMobileRetryCountdownSeconds(retryAt)
  const label = formatMobileNativeChatActiveTurnLabel(
    { ...line, waitingFor },
    t,
    remainingRetrySeconds
  )
  // Android has no inline selection; the finished row's long-press sheet copies the live text too.
  const { openActions } = useContext(MobileNativeChatRowOverlaysContext)
  if (resolved.source === 'compacting') {
    return (
      <View className="px-4">
        <MobileNativeChatDivider label={label} state="running" />
      </View>
    )
  }
  return (
    <View>
      {/* One element for every state of the line, so TalkBack hears each new label; the body
          sits outside it. */}
      <Pressable
        // Matches the finished reasoning row's geometry so its takeover cannot shift the text.
        className="-my-1.5 min-h-11 flex-row items-center gap-2 px-4 py-1.5"
        style={({ pressed }) => reasoning && pressed && transcriptPressed}
        onPress={
          reasoning
            ? () => onToggleReasoning(nativeChatReasoningDisclosureKey(reasoning.message.id))
            : undefined
        }
        accessibilityRole={reasoning ? 'button' : undefined}
        accessibilityState={reasoning ? { expanded: open } : undefined}
        accessibilityLabel={label}
        accessibilityLiveRegion="polite"
      >
        <View className="w-6 items-center overflow-visible">
          <Spinner />
        </View>
        <Text variant="footnote" tone="muted" className="shrink" numberOfLines={1}>
          {label}
        </Text>
        {reasoning ? (
          <View style={open ? CARET_OPEN : undefined}>
            <Icon icon={ChevronRight} size={16} color={colors.mutedForeground} />
          </View>
        ) : null}
      </Pressable>
      {reasoning && open ? (
        <View className="px-4">
          <MobileNativeChatReasoningBody
            positionKey={nativeChatReasoningDisclosureKey(reasoning.message.id)}
            markdown={reasoning.markdown}
            streaming
            fontScale={fontScale}
            onLongPress={INLINE_TEXT_SELECTION ? undefined : () => openActions(reasoning.message)}
          />
        </View>
      ) : null}
    </View>
  )
}

const CARET_OPEN = { transform: [{ rotate: '90deg' }] } as const
