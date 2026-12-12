import { MobileBotAvatar } from '../../../../bots/MobileBotAvatar'
import { MobileNativeChatBotIdentityContext } from '../../mobile-native-chat-bot-identity'
import { useContext, useState } from 'react'
import { Pressable, Text, View } from 'react-native'
import { ChevronRight } from 'lucide-react-native'
import { nativeChatElapsedSeconds } from '../../../../../../src/shared/native-chat/transcript/turns/native-chat-turn-status'
import {
  formatMobileNativeChatTurnStatusLabel,
  nativeChatTurnStatusCopy
} from './native-chat-turn-status-copy'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { LoadingSpinner } from '../../../../components/feedback/LoadingSpinner'
import type { AgentTurnOutcome } from '../../../../../../src/shared/agent-status/lifecycle/agent-turn-outcome'
import { feedback, layout, spacing, type } from '../../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../../theme/themed-styles'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'
import { useNow } from '../../../../hooks/use-now'
import {
  scaledType,
  TRANSCRIPT_GLYPH_SLOT,
  TRANSCRIPT_TEXT_INDENT,
  turnLineHit
} from './mobile-native-chat-message-styles'

const TURN_LABEL_SIZE = 17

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
  trailing,
  live = false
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
  /** The live line under it would only say "Working…" or "Waiting for <agent>…", so it is not drawn: the row spins in its place. */
  live?: boolean
}): React.JSX.Element {
  const styles = useThemedStyles(stylesSheet)
  const colors = useMobileColors()
  const t = useMobileTranslation()
  const bot = useContext(MobileNativeChatBotIdentityContext)
  const settled = workedSeconds != null || Boolean(pendingLabel)
  const elapsedSeconds = useElapsedSeconds(startedAt, !settled)
  const label =
    pendingLabel ??
    formatMobileNativeChatTurnStatusLabel({ workedSeconds, elapsedSeconds, verdict }, t)
  const nameScale =
    fontScale !== 1
      ? scaledType(
          type.chatAuthor.fontSize,
          fontScale,
          type.chatAuthor.lineHeight - type.chatAuthor.fontSize
        )
      : null
  const labelScale = bot?.showName
    ? fontScale !== 1
      ? scaledType(
          type.chatMeta.fontSize,
          fontScale,
          type.chatMeta.lineHeight - type.chatMeta.fontSize
        )
      : null
    : scaledType(TURN_LABEL_SIZE, fontScale, 5)

  const identity = bot ? (
    <View style={styles.identity} accessibilityRole="image" accessibilityLabel={bot.name}>
      <MobileBotAvatar avatar={bot.avatar} size={24} />
    </View>
  ) : null

  if (settled && onToggleExpanded) {
    return (
      <Pressable
        style={({ pressed }) => [
          styles.row,
          styles.hit,
          workedSeconds != null && styles.worked,
          pressed && styles.pressed
        ]}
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
        {bot?.showName ? (
          <Text style={[styles.name, nameScale]} numberOfLines={1}>
            {bot.name}
          </Text>
        ) : null}
        <Text
          style={[styles.label, bot?.showName && styles.labelBesideName, labelScale]}
          numberOfLines={1}
        >
          {label}
        </Text>
        <View style={expanded ? styles.caretOpen : undefined}>
          <ChevronRight size={16 * fontScale} color={colors.textMuted} strokeWidth={2} />
        </View>
      </Pressable>
    )
  }

  return (
    <View style={[styles.row, workedSeconds != null && styles.worked]}>
      {identity}
      {live ? (
        <LoadingSpinner size={(bot?.showName ? 13 : 16) * fontScale} color={colors.textSecondary} />
      ) : null}
      {bot?.showName ? (
        <Text style={[styles.name, nameScale]} numberOfLines={1}>
          {bot.name}
        </Text>
      ) : null}
      <Text
        style={[styles.label, bot?.showName && styles.labelBesideName, labelScale]}
        numberOfLines={1}
      >
        {label}
      </Text>
      {trailing ? <View style={styles.trailing}>{trailing}</View> : null}
    </View>
  )
}

// One 32 pt turn line on the prose edge. In a room the 24 pt face fills the glyph slot, so the name sits
// on the same text column as the event lines under it.
const stylesSheet = themedStyleSheet((colors) => ({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xsm,
    minHeight: spacing.xxl,
    paddingHorizontal: layout.screenInset
  },
  // The 32 pt line inside a 44 pt target; the rows around it pad their own 8 pt part gap.
  hit: turnLineHit,
  worked: { paddingVertical: spacing.lg, marginVertical: 0 },
  // With the row's 6 pt gap, words start on the transcript's text column.
  identity: {
    marginRight: TRANSCRIPT_TEXT_INDENT - TRANSCRIPT_GLYPH_SLOT - spacing.xsm
  },
  pressed: {
    opacity: feedback.pressedOpacity
  },
  // A room names who spoke, as a chat's header names its agent.
  name: {
    ...type.chatAuthor,
    color: colors.textPrimary,
    flexShrink: 1
  },
  label: {
    color: colors.textSecondary,
    fontVariant: ['tabular-nums'],
    flexShrink: 1
  },
  // A long name truncates first, so the status stays whole on its one line.
  labelBesideName: {
    ...type.chatMeta,
    flexShrink: 0,
    maxWidth: '60%'
  },
  trailing: {
    marginLeft: 'auto'
  },
  caretOpen: {
    transform: [{ rotate: '90deg' }]
  }
}))
