import { useContext } from 'react'
import { Pressable, Text, View } from 'react-native'
import {
  Activity,
  Brain,
  ChevronRight,
  CircleStop,
  Clock,
  Hourglass,
  RotateCw,
  type LucideIcon
} from 'lucide-react-native'
import { DisclosureChevron } from '../../../../components/list/DisclosureChevron'
import { MOBILE_NATIVE_CHAT_LIVE_LINE_ID } from '../viewport/mobile-native-chat-line-glide'
import { MobileNativeChatLeaveTailContext } from '../viewport/mobile-native-chat-leave-tail-context'
import { nativeChatReasoningDisclosureKey } from '../../../../../../src/shared/native-chat/transcript/row-content/native-chat-reasoning-row'
import {
  formatMobileBackgroundWaitLabel,
  formatMobileNativeChatActiveTurnLabel,
  formatMobileNativeChatDuration,
  formatMobileNativeChatTurnStatusLabel
} from './native-chat-turn-status-copy'
import { MobileNativeChatCompactionMarker } from '../MobileNativeChatDivider'
import {
  describeNativeChatActiveTurnLabel,
  nativeChatElapsedSeconds,
  type NativeChatActiveTurnLabel
} from '../../../../../../src/shared/native-chat/transcript/turns/native-chat-turn-status'
import { useSharedNowSnapshot } from '../../../../hooks/use-now'
import { ControlSwap } from '../../../../components/motion/ControlSwap'
import type { Translate } from '../../../../i18n/mobile-i18n'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { INLINE_TEXT_SELECTION } from '../../../../platform/text-selection/inline-text-selection'
import { MobileNativeChatBreathing } from './MobileNativeChatBreathing'
import { useWorkingShimmer } from '../../../../components/motion/use-working-motion'
import { feedback, layout } from '../../../../theme/mobile-theme'
import {
  chatRowType,
  scaledTranscriptGlyphSize,
  TRANSCRIPT_GLYPH_SLOT,
  TRANSCRIPT_TEXT_INDENT,
  turnLineHit,
  TRANSCRIPT_CHEVRON_SIZE
} from './mobile-native-chat-message-styles'
import { themedStyleSheet, useThemedStyles } from '../../../../theme/themed-styles'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'
import { MobileNativeChatReasoningBody } from '../message-content/MobileNativeChatReasoningRow'
import { MobileNativeChatRowOverlaysContext } from '../message-actions/mobile-native-chat-row-overlays'
import type { MobileNativeChatLiveLine as LiveLine } from '../turn-state/use-mobile-native-chat-turn-disclosure'
import { useMobileRetryCountdownSeconds } from './use-mobile-retry-countdown-seconds'

type LiveWords = {
  /** Names what the line says; a clock, count or countdown in it ticks in place. */
  key: string
  Glyph: LucideIcon
  /** Null: only the clock, "Working for 12s". */
  label: string | null
  /** When the turn began, on a line that counts. */
  startedAt: number | null
  /** The agent works; waiting on someone else, the line holds still. */
  moves: boolean
}

function liveWordsOf(
  line: LiveLine,
  resolved: NativeChatActiveTurnLabel,
  remainingRetrySeconds: number,
  t: Translate
): LiveWords {
  if (line.waitingOnYou) {
    const label = t('chat.turnStatus.waitingForYou', 'Waiting for you')
    return { key: 'waitingOnYou', Glyph: Hourglass, label, startedAt: null, moves: false }
  }
  if (resolved.source === 'backgroundWait') {
    return {
      key: 'backgroundWait',
      Glyph: Clock,
      label: formatMobileBackgroundWaitLabel(resolved.backgroundWait, t),
      startedAt: null,
      moves: false
    }
  }
  if (line.waitingOnTasks) {
    const { count, commands } = line.waitingOnTasks
    const label = commands
      ? t('chat.liveLine.waitingOnCommands', 'Waiting on {{count}} commands', {
          count,
          defaultValue_one: 'Waiting on {{count}} command'
        })
      : t('chat.liveLine.waitingOnTasks', 'Waiting on {{count}} background tasks', {
          count,
          defaultValue_one: 'Waiting on {{count}} background task'
        })
    return { key: 'waitingOnTasks', Glyph: Clock, label, startedAt: null, moves: false }
  }
  const startedAt = line.startedAt ?? null
  const working =
    (resolved.source === 'status' && resolved.key === 'working') ||
    (resolved.source === 'activity' && line.repeatsRun)
  if (working && startedAt !== null) {
    return { key: 'clock', Glyph: Activity, label: null, startedAt, moves: true }
  }
  const thinks = resolved.source === 'status' && resolved.key === 'thinking'
  return {
    key:
      resolved.source === 'status'
        ? resolved.key
        : resolved.source === 'activity'
          ? resolved.text
          : resolved.source,
    Glyph:
      resolved.source === 'retry'
        ? RotateCw
        : resolved.source === 'waiting'
          ? Hourglass
          : resolved.source === 'status' && resolved.key === 'stopping'
            ? CircleStop
            : line.reasoning || thinks
              ? Brain
              : Activity,
    label: formatMobileNativeChatActiveTurnLabel(
      { ...line, waitingFor: resolved.source === 'waiting' ? resolved.agentName : null },
      t,
      remainingRetrySeconds
    ),
    startedAt: resolved.source === 'activity' || thinks ? startedAt : null,
    moves: true
  }
}

function LiveClock({ startedAt, alone }: { startedAt: number; alone: boolean }): string {
  const t = useMobileTranslation()
  const elapsedSeconds = useSharedNowSnapshot(1_000, (now) =>
    nativeChatElapsedSeconds(startedAt, startedAt, now)
  )
  return alone
    ? formatMobileNativeChatTurnStatusLabel({ elapsedSeconds }, t)
    : formatMobileNativeChatDuration(elapsedSeconds, t)
}

/** The glyph breathes and a band of light crosses the words, as ChatGPT's "Thinking…". */
function LiveLineWords({
  words: { Glyph, label, startedAt, moves },
  fontScale
}: {
  words: LiveWords
  fontScale: number
}): React.JSX.Element {
  const styles = useThemedStyles(stylesSheet)
  const colors = useMobileColors()
  const labelType = chatRowType(fontScale)
  const shimmer = useWorkingShimmer(moves, colors.textMuted, colors.textPrimary)
  return (
    <View style={styles.lead}>
      <MobileNativeChatBreathing active={moves} style={styles.glyph}>
        <Glyph
          size={scaledTranscriptGlyphSize(fontScale)}
          color={colors.textMuted}
          strokeWidth={2}
        />
      </MobileNativeChatBreathing>
      <Text
        ref={shimmer.ref}
        style={[styles.label, labelType, shimmer.style]}
        numberOfLines={1}
        // A screen reader hears a new step, not every second.
        accessibilityLiveRegion={label === null ? 'none' : undefined}
      >
        {label ?? (startedAt === null ? null : <LiveClock startedAt={startedAt} alone />)}
      </Text>
      {label !== null && startedAt !== null ? (
        <Text style={[styles.clock, labelType]} accessibilityLiveRegion="none">
          <LiveClock startedAt={startedAt} alone={false} />
        </Text>
      ) : null}
    </View>
  )
}

/** A running turn's one line, always under its rows: what it does, for how long, and any open thought. */
export function MobileNativeChatLiveLine({
  line,
  waitingOn,
  onToggleReasoning,
  fontScale,
  gapAbove
}: {
  line: LiveLine
  /** The chat's agent, named on the line until it takes the message. */
  waitingOn: string | null
  onToggleReasoning: (key: string) => void
  fontScale: number
  /** The list's gap under the last row it draws. */
  gapAbove: number
}): React.JSX.Element {
  const styles = useThemedStyles(stylesSheet)
  const colors = useMobileColors()
  const t = useMobileTranslation()
  const { reasoning, reasoningExpanded } = line
  const open = reasoning !== null && reasoningExpanded
  const waitingFor = line.awaitsAgent && line.startedAt == null ? waitingOn : null
  const resolved = describeNativeChatActiveTurnLabel({ ...line, waitingFor })
  const retryAt = resolved.source === 'retry' ? resolved.retry.retryAt : undefined
  const remainingRetrySeconds = useMobileRetryCountdownSeconds(retryAt)
  // Android has no inline selection; the finished row's long-press sheet copies the live text too.
  const { openActions } = useContext(MobileNativeChatRowOverlaysContext)
  const leaveTail = useContext(MobileNativeChatLeaveTailContext)
  const words = liveWordsOf(line, resolved, remainingRetrySeconds, t)
  // A margin, so a changed gap slides with the line instead of jumping inside it.
  const apart = { marginTop: gapAbove }
  if (resolved.source === 'compacting' && !line.waitingOnYou) {
    return (
      <View style={[styles.body, apart]}>
        <MobileNativeChatCompactionMarker
          label={words.label ?? ''}
          fontScale={fontScale}
          state="running"
        />
      </View>
    )
  }
  return (
    <View testID={MOBILE_NATIVE_CHAT_LIVE_LINE_ID} style={apart}>
      {/* One element for every state of the line, so TalkBack hears each new label; the body
          sits outside it. */}
      <Pressable
        style={({ pressed }) => [styles.row, reasoning && pressed && styles.pressed]}
        onPress={
          reasoning
            ? () => {
                leaveTail?.(!open, true)
                onToggleReasoning(nativeChatReasoningDisclosureKey(reasoning.message.id))
              }
            : undefined
        }
        accessibilityRole={reasoning ? 'button' : undefined}
        accessibilityState={reasoning ? { expanded: open } : undefined}
        accessibilityLabel={words.label ?? undefined}
        accessibilityLiveRegion="polite"
      >
        <ControlSwap line swapKey={words.key}>
          <LiveLineWords words={words} fontScale={fontScale} />
        </ControlSwap>
        {reasoning ? (
          <View style={styles.rowEnd}>
            <DisclosureChevron expanded={open} collapsedDeg={0} expandedDeg={90}>
              <ChevronRight
                size={TRANSCRIPT_CHEVRON_SIZE * fontScale}
                color={colors.textMuted}
                strokeWidth={2}
              />
            </DisclosureChevron>
          </View>
        ) : null}
      </Pressable>
      {reasoning && open ? (
        <View style={styles.body}>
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

// Match the finished reasoning row's geometry so its takeover cannot shift the text.
const stylesSheet = themedStyleSheet((colors) => ({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: TRANSCRIPT_TEXT_INDENT - TRANSCRIPT_GLYPH_SLOT,
    paddingHorizontal: layout.screenInset,
    ...turnLineHit
  },
  // The glyph's slot and the words, on the transcript's two columns.
  lead: {
    flexShrink: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: TRANSCRIPT_TEXT_INDENT - TRANSCRIPT_GLYPH_SLOT
  },
  glyph: {
    width: TRANSCRIPT_GLYPH_SLOT,
    alignItems: 'center',
    overflow: 'visible'
  },
  pressed: {
    opacity: feedback.pressedOpacity
  },
  label: {
    color: colors.textMuted,
    fontVariant: ['tabular-nums'],
    flexShrink: 1
  },
  clock: {
    color: colors.textMuted,
    fontVariant: ['tabular-nums'],
    flexShrink: 0
  },
  rowEnd: { marginLeft: 'auto' },
  body: {
    paddingHorizontal: layout.screenInset
  }
}))
