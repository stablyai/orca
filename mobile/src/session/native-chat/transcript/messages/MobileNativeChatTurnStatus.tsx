import { MobileBotAvatar } from '../../../../bots/avatars/MobileBotAvatar'
import { MobileNativeChatBotIdentityContext } from '../../mobile-native-chat-bot-identity'
import { MobileNativeChatLeaveTailContext } from '../viewport/mobile-native-chat-leave-tail-context'
import { useContext, useState } from 'react'
import { Pressable, Text, View } from 'react-native'
import { ChevronRight } from 'lucide-react-native'
import { DisclosureChevron } from '../../../../components/list/DisclosureChevron'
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
import type { AgentTurnOutcome } from '../../../../../../src/shared/agent-status/lifecycle/agent-turn-outcome'
import { feedback, layout, spacing, type } from '../../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../../theme/themed-styles'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'
import { useSharedNowSnapshot } from '../../../../hooks/use-now'
import {
  chatMetaType,
  chatRowType,
  TRANSCRIPT_GLYPH_SLOT,
  TRANSCRIPT_TEXT_INDENT,
  turnLineHit,
  TRANSCRIPT_CHEVRON_SIZE
} from './mobile-native-chat-message-styles'

const UNFINISHED: ReadonlySet<string> = new Set(['failure', 'cancellation', 'superseded'])

function WorkingTime({
  startedAt,
  mountedAt
}: {
  startedAt: number | null
  mountedAt: number
}): string {
  const t = useMobileTranslation()
  const elapsedSeconds = useSharedNowSnapshot(1_000, (now) =>
    nativeChatElapsedSeconds(startedAt, mountedAt, now)
  )
  return formatMobileNativeChatTurnStatusLabel({ elapsedSeconds }, t)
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
  /** What the turn did: a settled turn that succeeded says this, with its time at the row's end. */
  summary?: MobileNativeChatTurnSummary
}): React.JSX.Element {
  const styles = useThemedStyles(stylesSheet)
  const colors = useMobileColors()
  const t = useMobileTranslation()
  const bot = useContext(MobileNativeChatBotIdentityContext)
  const leaveTail = useContext(MobileNativeChatLeaveTailContext)
  const settled = workedSeconds != null || Boolean(pendingLabel)
  // The fallback starts at mount, even if the turn first appears as a pending request.
  const [mountedAt] = useState(() => Date.now())
  // A failed or stopped turn keeps saying so; one that went through says what it did.
  const said =
    summary &&
    (summary.clauses.length > 0 || summary.failed > 0 || summary.workers > 0) &&
    workedSeconds != null &&
    !UNFINISHED.has(verdict ?? '')
      ? mobileNativeChatTurnSummaryWords(summary, t)
      : null
  // A chat's settled line says how long the turn took, as ChatGPT's "Thought for 12s"; its steps are a
  // tap away and its files sit in the card under the reply. A room, which names who spoke, keeps its steps.
  const inline = !bot?.showName
  const words =
    pendingLabel ??
    (inline ? null : said?.words) ??
    (workedSeconds == null
      ? null
      : formatMobileNativeChatTurnStatusLabel({ workedSeconds, elapsedSeconds: 0, verdict }, t))
  const durationWords =
    !inline && said && workedSeconds != null ? formatNativeChatDuration(workedSeconds, t) : null
  const duration = durationWords ? (
    <Text style={[styles.value, chatMetaType(fontScale)]} numberOfLines={1}>
      {durationWords}
    </Text>
  ) : null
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

  // A chat's settled line is words alone, on the prose's edge.
  const identity = bot?.showName ? (
    <View style={styles.identity} accessibilityRole="image" accessibilityLabel={bot.name}>
      <MobileBotAvatar avatar={bot.avatar} size={TRANSCRIPT_GLYPH_SLOT} />
    </View>
  ) : null

  if (settled && onToggleExpanded) {
    return (
      <Pressable
        style={({ pressed }) => [styles.row, styles.hit, pressed && styles.pressed]}
        onPress={() => {
          leaveTail?.(!expanded)
          onToggleExpanded()
        }}
        accessibilityRole="button"
        accessibilityState={{ expanded }}
        aria-expanded={expanded}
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
          <Text style={[styles.name, chatRowType(fontScale)]} numberOfLines={1}>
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
        <View style={!inline && !duration && styles.rowEnd}>
          <DisclosureChevron expanded={expanded} collapsedDeg={0} expandedDeg={90}>
            <ChevronRight
              size={TRANSCRIPT_CHEVRON_SIZE * fontScale}
              color={colors.textMuted}
              strokeWidth={2}
            />
          </DisclosureChevron>
        </View>
      </Pressable>
    )
  }

  const label = words ?? <WorkingTime startedAt={startedAt} mountedAt={mountedAt} />
  return (
    <View style={styles.row}>
      {identity}
      {bot?.showName ? (
        <Text style={[styles.name, chatRowType(fontScale)]} numberOfLines={1}>
          {bot.name}
        </Text>
      ) : null}
      {label ? (
        <Text
          style={[styles.label, bot?.showName && styles.labelBesideName, labelScale]}
          numberOfLines={1}
        >
          {label}
        </Text>
      ) : null}
      {failure}
      {duration}
      {trailing ? <View style={styles.trailing}>{trailing}</View> : null}
    </View>
  )
}

// One 32 pt turn line. A bot's face fills the glyph slot, so the words sit on the event lines' text column. The list sets the space around it.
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
    fontWeight: '600',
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
  // A room's turn time at the row's end, as tool rows hold theirs.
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
  rowEnd: { marginLeft: 'auto' }
}))
