import { MobileBotAvatar } from '../../../../bots/MobileBotAvatar'
import { MobileNativeChatBotIdentityContext } from '../../mobile-native-chat-bot-identity'
import { useContext, useState } from 'react'
import { Pressable, Text, View } from 'react-native'
import { Activity, ChevronRight, Clock, ListChecks } from 'lucide-react-native'
import {
  formatNativeChatDuration,
  nativeChatElapsedSeconds
} from '../../../../../../src/shared/native-chat/transcript/turns/native-chat-turn-status'
import {
  mobileNativeChatTurnSummaryWords,
  type MobileNativeChatTurnSummary
} from '../turn-state/mobile-native-chat-turn-summary'
import {
  formatMobileNativeChatTurnStatusLabel,
  nativeChatTurnStatusCopy
} from './native-chat-turn-status-copy'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { MobileNativeChatBreathing } from './MobileNativeChatBreathing'
import type { AgentTurnOutcome } from '../../../../../../src/shared/agent-status/lifecycle/agent-turn-outcome'
import { feedback, layout, spacing, type } from '../../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../../theme/themed-styles'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'
import { useNow } from '../../../../hooks/use-now'
import {
  chatMetaType,
  chatRowType,
  scaledTranscriptGlyphSize,
  scaledType,
  TRANSCRIPT_GLYPH_SLOT,
  TRANSCRIPT_TEXT_INDENT,
  turnLineHit,
  TRANSCRIPT_CHEVRON_SIZE
} from './mobile-native-chat-message-styles'

const UNFINISHED: ReadonlySet<string> = new Set(['failure', 'cancellation', 'superseded'])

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
  live = false,
  summary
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
  /** What the turn did: a settled turn that succeeded says this, with its time at the row's end. */
  summary?: MobileNativeChatTurnSummary
}): React.JSX.Element {
  const styles = useThemedStyles(stylesSheet)
  const colors = useMobileColors()
  const t = useMobileTranslation()
  const bot = useContext(MobileNativeChatBotIdentityContext)
  const settled = workedSeconds != null || Boolean(pendingLabel)
  const elapsedSeconds = useElapsedSeconds(startedAt, !settled)
  // A failed or stopped turn keeps saying so; one that went through says what it did.
  const said =
    summary &&
    (summary.clauses.length > 0 || summary.failed > 0 || summary.workers > 0) &&
    workedSeconds != null &&
    !UNFINISHED.has(verdict ?? '')
      ? mobileNativeChatTurnSummaryWords(summary, t)
      : null
  const label =
    pendingLabel ??
    said?.words ??
    formatMobileNativeChatTurnStatusLabel({ workedSeconds, elapsedSeconds, verdict }, t)
  const words = label
  const durationWords =
    said && workedSeconds != null ? formatNativeChatDuration(workedSeconds, t) : null
  const duration = durationWords ? (
    <Text style={[styles.value, chatMetaType(fontScale)]} numberOfLines={1}>
      {durationWords}
    </Text>
  ) : null
  const nameScale =
    fontScale !== 1
      ? scaledType(
          type.chatAuthor.fontSize,
          fontScale,
          type.chatAuthor.lineHeight - type.chatAuthor.fontSize
        )
      : null
  const labelScale = bot?.showName ? chatMetaType(fontScale) : chatRowType(fontScale)
  // The failure never truncates away: the summary's words shrink before it does.
  const failure = said?.failed ? (
    <Text
      style={[styles.failed, bot?.showName && !words && styles.labelBesideName, labelScale]}
      numberOfLines={1}
    >
      {words ? ` · ${said.failed}` : said.failed}
    </Text>
  ) : null
  const spinner =
    live && !settled ? (
      <MobileNativeChatBreathing active>
        <Activity
          size={scaledTranscriptGlyphSize(fontScale, 14)}
          color={colors.textMuted}
          strokeWidth={2}
        />
      </MobileNativeChatBreathing>
    ) : null

  // A room names which bot took the turn; in one bot's own chat the header already says, so the
  // summary keeps every chat's glyph.
  const identity = bot?.showName ? (
    <View style={styles.identity} accessibilityRole="image" accessibilityLabel={bot.name}>
      <MobileBotAvatar avatar={bot.avatar} size={TRANSCRIPT_GLYPH_SLOT} />
    </View>
  ) : (
    // A settled turn's clock takes the spinner's slot, so the line keeps the tool rows' glyph and text columns.
    <View style={styles.identity}>
      {spinner ??
        (settled || !bot?.showName ? (
          // A summary lists the turn's steps; a bare duration, live or settled, is a clock.
          said ? (
            <ListChecks
              size={scaledTranscriptGlyphSize(fontScale, 14)}
              color={colors.textMuted}
              strokeWidth={2}
            />
          ) : (
            <Clock
              size={scaledTranscriptGlyphSize(fontScale, 14)}
              color={colors.textMuted}
              strokeWidth={2}
            />
          )
        ) : null)}
    </View>
  )

  if (settled && onToggleExpanded) {
    return (
      <Pressable
        style={({ pressed }) => [styles.row, styles.hit, pressed && styles.pressed]}
        onPress={onToggleExpanded}
        accessibilityRole="button"
        accessibilityState={{ expanded }}
        accessibilityLabel={[
          bot?.name,
          words || null,
          said?.failed,
          durationWords,
          nativeChatTurnStatusCopy(t).toggleDetails
        ]
          .filter(Boolean)
          .join(', ')}
      >
        {identity}
        {bot?.showName ? (
          <Text style={[styles.name, nameScale]} numberOfLines={1}>
            {bot.name}
          </Text>
        ) : null}
        {words ? (
          <Text
            style={[styles.label, bot?.showName && styles.labelBesideName, labelScale]}
            numberOfLines={1}
          >
            {words}
          </Text>
        ) : null}
        {failure}
        {duration}
        <View style={[!duration && styles.rowEnd, expanded && styles.caretOpen]}>
          <ChevronRight
            size={TRANSCRIPT_CHEVRON_SIZE * fontScale}
            color={colors.textMuted}
            strokeWidth={2}
          />
        </View>
      </Pressable>
    )
  }

  return (
    <View style={styles.row}>
      {identity}
      {bot ? spinner : null}
      {bot?.showName ? (
        <Text style={[styles.name, nameScale]} numberOfLines={1}>
          {bot.name}
        </Text>
      ) : null}
      {words ? (
        <Text
          style={[styles.label, bot?.showName && styles.labelBesideName, labelScale]}
          numberOfLines={1}
        >
          {words}
        </Text>
      ) : null}
      {failure}
      {duration}
      {trailing ? <View style={styles.trailing}>{trailing}</View> : null}
    </View>
  )
}

// One 32 pt turn line. A bot's face, the live spinner or nothing fills the glyph slot, so the words always
// sit on the event lines' text column. The list sets the space around it.
const stylesSheet = themedStyleSheet((colors) => ({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xsm,
    minHeight: spacing.xxl,
    paddingHorizontal: layout.screenInset
  },
  // The 32 pt line inside a 44 pt target.
  hit: turnLineHit,
  // With the row's 6 pt gap, words start on the transcript's text column.
  identity: {
    width: TRANSCRIPT_GLYPH_SLOT,
    alignItems: 'center',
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
  // The turn's time at the row's end, as tool rows hold theirs.
  value: {
    marginLeft: 'auto',
    flexShrink: 0,
    color: colors.textMuted,
    fontVariant: ['tabular-nums']
  },
  failed: {
    color: colors.statusRed,
    flexShrink: 0
  },
  // With no time beside it, the chevron still holds the row's end.
  rowEnd: { marginLeft: 'auto' },
  caretOpen: {
    transform: [{ rotate: '90deg' }]
  }
}))
