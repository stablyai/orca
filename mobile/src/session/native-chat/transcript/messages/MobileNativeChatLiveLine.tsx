import { useContext } from 'react'
import { ChevronRight } from 'lucide-react-native'
import { nativeChatReasoningDisclosureKey } from '../../../../../../src/shared/native-chat/transcript/row-content/native-chat-reasoning-row'
import { formatMobileNativeChatActiveTurnLabel } from './native-chat-turn-status-copy'
import { MobileNativeChatDivider } from '../MobileNativeChatDivider'
import { describeNativeChatActiveTurnLabel } from '../../../../../../src/shared/native-chat/transcript/turns/native-chat-turn-status'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { INLINE_TEXT_SELECTION } from '../../../../platform/text-selection/inline-text-selection'
import { Spinner } from '../../../../ui/components/Progress'
import {
  HALF_RULE_GAP,
  TURN_LINE_HEIGHT,
  transcriptPressed
} from './mobile-native-chat-message-styles'
import { cn, Pressable, View } from '../../../../ui/primitives'
import { Text } from '../../../../ui/components/Text'
import { Icon } from '../../../../ui/icon'
import { textStyles } from '../../../../ui/theme/tokens'
import { useUiColors } from '../../../../ui/theme/use-ui-colors'
import { MobileNativeChatReasoningBody } from '../message-content/MobileNativeChatReasoningRow'
import { MobileNativeChatRowOverlaysContext } from '../message-actions/mobile-native-chat-row-overlays'
import type { MobileNativeChatLiveLine as LiveLine } from '../turn-state/use-mobile-native-chat-turn-disclosure'
import { useMobileRetryCountdownSeconds } from './use-mobile-retry-countdown-seconds'
import { MobileNativeChatBotIdentityContext } from '../../mobile-native-chat-bot-identity'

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
  const bot = useContext(MobileNativeChatBotIdentityContext)
  const { hidden, underTurnBar } = line
  if (resolved.source === 'compacting') {
    return (
      <View className="px-4" style={underTurnBar ? UNDER_TURN_BAR : undefined}>
        <MobileNativeChatDivider label={label} state="running" />
      </View>
    )
  }
  return (
    <View style={underTurnBar && !hidden ? UNDER_TURN_BAR : undefined}>
      {/* One element for every state of the line, so TalkBack hears each new label; the body
          sits outside it. Hidden, it stays mounted and empty, so the first step it fills is heard. */}
      <Pressable
        // Matches the finished reasoning row's geometry so its takeover cannot shift the text.
        className={
          hidden
            ? 'h-0 overflow-hidden'
            : '-my-1.5 min-h-11 flex-row items-center gap-2 px-4 py-1.5'
        }
        style={({ pressed }) => !hidden && reasoning && pressed && transcriptPressed}
        onPress={
          reasoning
            ? () => onToggleReasoning(nativeChatReasoningDisclosureKey(reasoning.message.id))
            : undefined
        }
        accessibilityRole={reasoning ? 'button' : undefined}
        accessibilityState={reasoning ? { expanded: open } : undefined}
        accessibilityLabel={hidden ? undefined : label}
        accessibilityLiveRegion="polite"
      >
        {hidden ? null : (
          <>
            {/* Under the turn line of a chat with no face, the spinner starts on the text edge. */}
            <View
              className={cn(
                'w-6 overflow-visible',
                underTurnBar && !bot ? 'items-start' : 'items-center'
              )}
            >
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
          </>
        )}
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
// The other half of the 20 pt gap the turn line's hairline centres in, measured to the text, as
// under a finished turn line: the 32 pt line's own space above the text counts toward it.
const UNDER_TURN_BAR = {
  marginTop: HALF_RULE_GAP - (TURN_LINE_HEIGHT - textStyles.footnote.lineHeight) / 2
} as const
