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
import { MobileNativeChatLeaveTailContext } from '../viewport/mobile-native-chat-leave-tail-context'
import { nativeChatReasoningDisclosureKey } from '../../../../../../src/shared/native-chat/transcript/row-content/native-chat-reasoning-row'
import { formatMobileNativeChatActiveTurnLabel } from './native-chat-turn-status-copy'
import { MobileNativeChatCompactionMarker } from '../MobileNativeChatDivider'
import { describeNativeChatActiveTurnLabel } from '../../../../../../src/shared/native-chat/transcript/turns/native-chat-turn-status'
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

// Keep the clock in the turn bar; the live line may disclose reasoning whose standalone row is hidden.
export function MobileNativeChatLiveLine({
  line,
  waitingOn,
  onToggleReasoning,
  fontScale,
  gapAbove
}: {
  line: LiveLine
  /** The chat's agent, named on the line until the turn's first output. */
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
  const waitingFor = line.awaitsAgent ? waitingOn : null
  const resolved = describeNativeChatActiveTurnLabel({ ...line, waitingFor })
  const retryAt = resolved.source === 'retry' ? resolved.retry.retryAt : undefined
  const remainingRetrySeconds = useMobileRetryCountdownSeconds(retryAt)
  const waitingOnTasks = line.waitingOnTasks
  const label = waitingOnTasks
    ? waitingOnTasks.commands
      ? t('chat.liveLine.waitingOnCommands', 'Waiting on {{count}} commands', {
          count: waitingOnTasks.count,
          defaultValue_one: 'Waiting on {{count}} command'
        })
      : t('chat.liveLine.waitingOnTasks', 'Waiting on {{count}} background tasks', {
          count: waitingOnTasks.count,
          defaultValue_one: 'Waiting on {{count}} background task'
        })
    : formatMobileNativeChatActiveTurnLabel({ ...line, waitingFor }, t, remainingRetrySeconds)
  const Glyph: LucideIcon = waitingOnTasks
    ? Clock
    : resolved.source === 'retry'
      ? RotateCw
      : resolved.source === 'waiting'
        ? Hourglass
        : resolved.source === 'status' && resolved.key === 'stopping'
          ? CircleStop
          : reasoning || (resolved.source === 'status' && resolved.key === 'thinking')
            ? Brain
            : Activity
  // Android has no inline selection; the finished row's long-press sheet copies the live text too.
  const { openActions } = useContext(MobileNativeChatRowOverlaysContext)
  const leaveTail = useContext(MobileNativeChatLeaveTailContext)
  const { hidden } = line
  const labelType = chatRowType(fontScale)
  const shimmer = useWorkingShimmer(
    !hidden && !waitingOnTasks,
    colors.textMuted,
    colors.textPrimary
  )
  const glyphSize = scaledTranscriptGlyphSize(fontScale)
  const apart = gapAbove > 0 ? { paddingTop: gapAbove } : undefined
  if (resolved.source === 'compacting') {
    return (
      <View style={[styles.body, apart]}>
        <MobileNativeChatCompactionMarker label={label} fontScale={fontScale} state="running" />
      </View>
    )
  }
  return (
    <View style={!hidden ? apart : undefined}>
      {/* One element for every state of the line, so TalkBack hears each new label; the body
          sits outside it. Hidden, it stays mounted and empty, so the first step it fills is heard. */}
      <Pressable
        style={({ pressed }) =>
          hidden ? styles.hidden : [styles.row, reasoning && pressed && styles.pressed]
        }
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
        accessibilityLabel={hidden ? undefined : label}
        accessibilityLiveRegion="polite"
      >
        {hidden ? null : (
          <>
            {/* Waiting on its background work, the agent does nothing: the line holds still. The
                glyph breathes and a band of light crosses the words, as ChatGPT's "Thinking…". */}
            <View style={styles.lead}>
              <MobileNativeChatBreathing active={!waitingOnTasks} style={styles.glyph}>
                <Glyph size={glyphSize} color={colors.textMuted} strokeWidth={2} />
              </MobileNativeChatBreathing>
              <Text
                ref={shimmer.ref}
                style={[styles.label, labelType, shimmer.style]}
                numberOfLines={1}
              >
                {label}
              </Text>
            </View>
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
          </>
        )}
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
  hidden: {
    height: 0,
    overflow: 'hidden'
  },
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
    flexShrink: 1
  },
  rowEnd: { marginLeft: 'auto' },
  body: {
    paddingHorizontal: layout.screenInset
  }
}))
