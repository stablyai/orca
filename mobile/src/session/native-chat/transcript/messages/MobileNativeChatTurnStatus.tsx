import { MobileBotAvatar } from '../../../../bots/MobileBotAvatar'
import { MobileNativeChatBotIdentityContext } from '../../mobile-native-chat-bot-identity'
import { useContext, useState } from 'react'
import { StyleSheet } from 'react-native'
import { ChevronRight } from 'lucide-react-native'
import { nativeChatElapsedSeconds } from '../../../../../../src/shared/native-chat/transcript/turns/native-chat-turn-status'
import {
  formatMobileNativeChatTurnStatusLabel,
  nativeChatTurnStatusCopy
} from './native-chat-turn-status-copy'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import type { AgentTurnOutcome } from '../../../../../../src/shared/agent-status/lifecycle/agent-turn-outcome'
import { Pressable, View } from '../../../../ui/primitives'
import { Text } from '../../../../ui/components/Text'
import { ICON_STROKE } from '../../../../ui/icon'
import { useUiColors } from '../../../../ui/theme/use-ui-colors'
import { useNow } from '../../../../hooks/use-now'
import { transcriptPressed, zoomedText } from './mobile-native-chat-message-styles'

// Stop ticking settled turns so old transcripts retain no timers.
function useElapsedSeconds(startedAt: number | null, counting: boolean): number {
  // Preserves the pre-stamp epoch for the frame before the turn's startedAt lands.
  const [mountedAt] = useState(() => Date.now())
  const now = useNow(1_000, counting)
  return counting ? nativeChatElapsedSeconds(startedAt, mountedAt, now) : 0
}

export function MobileNativeChatTurnStatus({
  pendingLabel,
  startedAt,
  workedSeconds,
  verdict,
  expanded = false,
  fontScale = 1,
  onToggleExpanded,
  trailing
}: {
  pendingLabel?: string
  startedAt: number | null
  workedSeconds?: number | null
  verdict?: AgentTurnOutcome
  expanded?: boolean
  fontScale?: number
  onToggleExpanded?: () => void
  /** At the row's end, inside its hairline, while the turn is unsettled: a group turn's Stop. */
  trailing?: React.ReactNode
}): React.JSX.Element {
  const colors = useUiColors()
  const t = useMobileTranslation()
  const bot = useContext(MobileNativeChatBotIdentityContext)
  const settled = workedSeconds != null || Boolean(pendingLabel)
  const elapsedSeconds = useElapsedSeconds(startedAt, !settled)
  const label =
    pendingLabel ??
    formatMobileNativeChatTurnStatusLabel({ workedSeconds, elapsedSeconds, verdict }, t)
  const labelVariant = bot?.showName ? 'caption' : 'footnote'

  const identity = bot ? (
    <View accessibilityRole="image" accessibilityLabel={bot.name}>
      <MobileBotAvatar avatar={bot.avatar} size={24} />
    </View>
  ) : null
  // A room names who spoke, as a chat's header names its agent.
  const name = bot?.showName ? (
    <Text
      variant="footnote"
      weight="semibold"
      className="shrink"
      style={zoomedText('footnote', fontScale)}
      numberOfLines={1}
    >
      {bot.name}
    </Text>
  ) : null
  // A long name truncates first, so the status stays whole on its one line.
  const status = (
    <Text
      variant={labelVariant}
      tone="muted"
      className={bot?.showName ? 'max-w-[60%] shrink-0' : 'shrink'}
      style={[TABULAR, zoomedText(labelVariant, fontScale)]}
      numberOfLines={1}
    >
      {label}
    </Text>
  )

  if (settled && onToggleExpanded) {
    return (
      <Pressable
        // The hairline stays on the 32 pt line inside the 44 pt target.
        className="-my-1.5 min-h-11 flex-row items-center gap-2 px-4 py-1.5"
        style={({ pressed }) => pressed && transcriptPressed}
        onPress={onToggleExpanded}
        accessibilityRole="button"
        accessibilityState={{ expanded }}
        accessibilityLabel={
          bot
            ? `${bot.name}, ${label}, ${nativeChatTurnStatusCopy(t).toggleDetails}`
            : nativeChatTurnStatusCopy(t).toggleDetails
        }
      >
        {identity}
        {name}
        {status}
        <View style={expanded ? CARET_OPEN : undefined}>
          <ChevronRight
            size={16 * fontScale}
            color={colors.mutedForeground}
            strokeWidth={ICON_STROKE}
          />
        </View>
        <View className="absolute right-0 bottom-1.5 left-0 bg-separator" style={HAIRLINE_HEIGHT} />
      </Pressable>
    )
  }

  return (
    <View
      className="min-h-8 flex-row items-center gap-2 border-separator px-4"
      style={HAIRLINE_BOTTOM}
    >
      {identity}
      {name}
      {status}
      {trailing ? <View className="ml-auto">{trailing}</View> : null}
    </View>
  )
}

// One 32 pt turn line on the prose edge. In a room the 24 pt face fills the glyph slot, so the name sits
// on the same text column as the event lines under it.
const TABULAR = { fontVariant: ['tabular-nums'] } as const
const CARET_OPEN = { transform: [{ rotate: '90deg' }] } as const
const HAIRLINE_HEIGHT = { height: StyleSheet.hairlineWidth } as const
const HAIRLINE_BOTTOM = { borderBottomWidth: StyleSheet.hairlineWidth } as const
