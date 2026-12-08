import { MobileBotAvatar } from '../../../../bots/MobileBotAvatar'
import { MobileNativeChatBotIdentityContext } from '../../mobile-native-chat-bot-identity'
import { useContext, useState } from 'react'
import { Pressable, StyleSheet, Text, View } from 'react-native'
import { ChevronRight } from '../../../../components/icons/app-icons'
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
import { HALF_RULE_GAP, scaledType, turnLineHit } from './mobile-native-chat-message-styles'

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
  spaced = false,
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
  /** A chat's turn line: 16 pt under the row before it, its hairline centred in the 20 pt gap under it. */
  spaced?: boolean
  /** The live line under it would only say "Working…" or "Waiting for <agent>…", so it is not drawn: the row spins in its place, with no hairline to divide. */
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
  const labelScale =
    fontScale !== 1
      ? bot?.showName
        ? scaledType(
            type.chatMeta.fontSize,
            fontScale,
            type.chatMeta.lineHeight - type.chatMeta.fontSize
          )
        : scaledType(
            type.footnote.fontSize,
            fontScale,
            type.footnote.lineHeight - type.footnote.fontSize
          )
      : null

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
          spaced && styles.spaced,
          spaced && styles.hitSpaced,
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
          <ChevronRight size={14 * fontScale} color={colors.textMuted} strokeWidth={2} />
        </View>
        <View style={[styles.hitRule, spaced && styles.hitRuleSpaced]} />
      </Pressable>
    )
  }

  return (
    <View
      style={[
        styles.row,
        spaced && styles.spaced,
        !live && styles.bar,
        !live && spaced && styles.barSpaced
      ]}
    >
      {identity}
      {live ? <LoadingSpinner size={12 * fontScale} color={colors.textMuted} /> : null}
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
  bar: {
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.borderSubtle
  },
  // The row before pads 8, so 8 more makes 16 above the line.
  spaced: {
    marginTop: spacing.sm
  },
  // The hairline sits half the 20 pt gap under the 32 pt line; the live line under it keeps the other half.
  barSpaced: {
    minHeight: spacing.xxl + HALF_RULE_GAP,
    paddingBottom: HALF_RULE_GAP
  },
  // The hairline stays on the 32 pt line inside the 44 pt target.
  hit: turnLineHit,
  // A finished line: the hairline 10 under the 32 pt line, and the next row's text 10 under that
  // (that row pads 8 of it).
  // Its 44 pt target hangs 6 pt past the 32 pt line, so the line still starts 16 pt under the row before.
  hitSpaced: {
    marginTop: spacing.sm - spacing.xsm,
    paddingBottom: spacing.xsm + spacing.lgx - spacing.sm,
    // minHeight counts the padding, so the 32 pt line keeps its height inside it.
    minHeight: spacing.xsm + spacing.xxl + spacing.xsm + spacing.lgx - spacing.sm
  },
  hitRuleSpaced: {
    bottom: spacing.xsm + HALF_RULE_GAP - spacing.sm
  },
  hitRule: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: spacing.xsm,
    height: StyleSheet.hairlineWidth,
    backgroundColor: colors.borderSubtle
  },
  identity: {
    marginRight: spacing.sm - spacing.xsm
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
    ...type.footnote,
    color: colors.textMuted,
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
