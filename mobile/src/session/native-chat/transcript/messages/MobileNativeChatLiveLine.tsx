import { useContext } from 'react'
import { Pressable, Text, View } from 'react-native'
import { ChevronRight } from 'lucide-react-native'
import { nativeChatReasoningDisclosureKey } from '../../../../../../src/shared/native-chat/transcript/row-content/native-chat-reasoning-row'
import { formatMobileNativeChatActiveTurnLabel } from './native-chat-turn-status-copy'
import { MobileNativeChatDivider } from '../MobileNativeChatDivider'
import { describeNativeChatActiveTurnLabel } from '../../../../../../src/shared/native-chat/transcript/turns/native-chat-turn-status'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { INLINE_TEXT_SELECTION } from '../../../../platform/text-selection/inline-text-selection'
import { LoadingSpinner } from '../../../../components/feedback/LoadingSpinner'
import { feedback, layout, spacing } from '../../../../theme/mobile-theme'
import {
  HALF_RULE_GAP,
  scaledTranscriptGlyphSize,
  scaledType,
  TEXT_SIZE,
  TRANSCRIPT_GLYPH_SLOT,
  TRANSCRIPT_TEXT_INDENT,
  TURN_LINE_HEIGHT,
  turnLineHit
} from './mobile-native-chat-message-styles'
import { themedStyleSheet, useThemedStyles } from '../../../../theme/themed-styles'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'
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
  const styles = useThemedStyles(stylesSheet)
  const colors = useMobileColors()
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
  const labelType = scaledType(TEXT_SIZE, fontScale, 5)
  const glyphSize = scaledTranscriptGlyphSize(fontScale)
  // Keeps the 10 pt gap from the turn line to the live label text across text zoom levels.
  const underTurnBarStyle = underTurnBar
    ? {
        marginTop: Math.max(
          0,
          HALF_RULE_GAP - Math.max(0, TURN_LINE_HEIGHT - labelType.lineHeight) / 2
        )
      }
    : undefined
  if (resolved.source === 'compacting') {
    return (
      <View style={[styles.body, underTurnBarStyle]}>
        <MobileNativeChatDivider label={label} state="running" />
      </View>
    )
  }
  return (
    <View style={!hidden ? (underTurnBarStyle ?? styles.apart) : undefined}>
      {/* One element for every state of the line, so TalkBack hears each new label; the body
          sits outside it. Hidden, it stays mounted and empty, so the first step it fills is heard. */}
      <Pressable
        style={({ pressed }) =>
          hidden ? styles.hidden : [styles.row, reasoning && pressed && styles.pressed]
        }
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
            <View style={[styles.glyph, underTurnBar && !bot && styles.glyphOnEdge]}>
              <LoadingSpinner size={glyphSize} color={colors.textSecondary} />
            </View>
            <Text style={[styles.label, labelType]} numberOfLines={1}>
              {label}
            </Text>
            {reasoning ? (
              <View style={open ? styles.caretOpen : undefined}>
                <ChevronRight size={16 * fontScale} color={colors.textMuted} strokeWidth={2} />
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
  glyphOnEdge: {
    alignItems: 'flex-start'
  },
  // 16 pt under the row before it, which pads the other 8.
  apart: {
    marginTop: spacing.sm
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: TRANSCRIPT_TEXT_INDENT - TRANSCRIPT_GLYPH_SLOT,
    paddingHorizontal: layout.screenInset,
    ...turnLineHit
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
    color: colors.textSecondary,
    flexShrink: 1
  },
  caretOpen: {
    transform: [{ rotate: '90deg' }]
  },
  body: {
    paddingHorizontal: layout.screenInset
  }
}))
