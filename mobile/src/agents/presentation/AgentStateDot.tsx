import { Activity, MessageCircleQuestion } from 'lucide-react-native'
import { Animated, View, type ViewStyle } from 'react-native'
import { agentStateLabel, type AgentDotState } from '../../worktree/agent-lineage/agent-row-display'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { radii, type MobilePalette } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import { useReduceMotion } from '../../platform/accessibility/use-reduced-motion'
import { useWorkingRingRotation } from '../../components/motion/use-working-motion'
import { useAgentRowVisible, useAgentSpinnerActive } from './agent-spinner-visibility'

export const AGENT_FAILURE_COLOR = '#ef4444'

const dotColors = (
  colors: MobilePalette
): Record<
  Exclude<
    AgentDotState,
    'working' | 'monitoring' | 'blocked' | 'waiting' | 'permission' | 'unverifiable'
  >,
  string
> => ({
  done: colors.agentDone,
  interrupted: colors.textMuted,
  failed: AGENT_FAILURE_COLOR,
  unconfirmed: colors.statusAmber,
  idle: 'rgba(115,115,115,0.4)'
})
/** The dot's box, so rows can line text up past it. */
export const AGENT_STATE_DOT_SIZE = 10

export function AgentQuestionIcon({ size }: { size: number }) {
  const colors = useMobileColors()
  return (
    <MessageCircleQuestion
      size={size}
      color={colors.agentQuestion}
      accessible={false}
      aria-hidden
    />
  )
}

// Match desktop AgentWorkingSpinner: a 2pt border on a 7–10pt ring leaves almost no hole and reads as a blob.
function workingRingStrokeWidth(size: number): number {
  if (size >= 16) {
    return 2
  }
  return size >= 12 ? 1.75 : 1.5
}

/** Polished working mark matching desktop AgentWorkingSpinner: a bright leading arc over a faint
 *  circular track. Spins only while mounted, visible, and active; Reduce Motion fills the ring. */
export function WorkingRing({
  size,
  style,
  paused = false,
  visibilityKey,
  inStep,
  strokeWidth = workingRingStrokeWidth(size)
}: {
  size: number
  style?: ViewStyle
  paused?: boolean
  visibilityKey?: string
  /** Turns with every other `inStep` ring. */
  inStep?: boolean
  strokeWidth?: number
}) {
  const colors = useMobileColors()
  const contextActive = useAgentSpinnerActive()
  const rowVisible = useAgentRowVisible(visibilityKey)
  // Unknown counts as reduced, the same as LoadingSpinner.
  const reduced = useReduceMotion()
  const animate = !reduced && !paused && contextActive && rowVisible
  const ring = useWorkingRingRotation(animate, inStep)
  return (
    <Animated.View
      ref={ring.ref}
      // One object, sides after the shorthand: react-native-web lets a later borderColor repaint the arc.
      style={[
        style,
        {
          width: size,
          height: size,
          borderRadius: radii.pill,
          borderWidth: strokeWidth,
          borderColor: reduced ? colors.agentWorking : colors.agentWorkingTrack,
          borderTopColor: colors.agentWorking
        },
        reduced ? undefined : ring.style
      ]}
    />
  )
}

/** `unverifiable` is a child row's lost contact: desktop's dashed amber ring, a missing-evidence
 *  mark rather than a state claim. */
export function AgentStateDot({
  state,
  size = AGENT_STATE_DOT_SIZE,
  ringStrokeWidth,
  decorative = false
}: {
  state: AgentDotState
  size?: number
  /** Overrides the working ring's size-based stroke. */
  ringStrokeWidth?: number
  decorative?: boolean
}) {
  const t = useMobileTranslation()
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const wrapperStyle =
    size === AGENT_STATE_DOT_SIZE ? styles.wrapper : [styles.wrapper, { width: size, height: size }]
  const hidden = decorative
    ? {
        'aria-hidden': true,
        accessibilityElementsHidden: true,
        importantForAccessibility: 'no-hide-descendants' as const
      }
    : undefined

  if (state === 'working') {
    return (
      <View {...hidden} style={wrapperStyle}>
        <WorkingRing size={size} strokeWidth={ringStrokeWidth} />
      </View>
    )
  }

  if (state === 'monitoring') {
    return (
      <View
        {...hidden}
        accessible={!decorative}
        style={wrapperStyle}
        accessibilityLabel={
          decorative
            ? undefined
            : t('components.agentStateDot.monitoring', 'Monitoring background tasks')
        }
      >
        <Activity size={size} color={colors.agentWorking} />
      </View>
    )
  }

  if (state === 'unverifiable') {
    const dashedSize = Math.max(8, size - 2)
    return (
      <View
        {...hidden}
        style={wrapperStyle}
        accessibilityLabel={
          decorative ? undefined : t('components.agentStateDot.unverifiable', 'No recent update')
        }
      >
        <View
          style={
            dashedSize === 8
              ? styles.dashedRing
              : [styles.dashedRing, { width: dashedSize, height: dashedSize }]
          }
        />
      </View>
    )
  }

  if (state === 'blocked' || state === 'waiting' || state === 'permission') {
    return (
      <View
        {...hidden}
        accessible={!decorative}
        style={wrapperStyle}
        accessibilityLabel={decorative ? undefined : agentStateLabel(state, t)}
      >
        <AgentQuestionIcon size={size} />
      </View>
    )
  }

  const dotSize = Math.round(size * 0.6)
  return (
    <View {...hidden} style={wrapperStyle}>
      <View
        style={[
          styles.dot,
          dotSize === 6 ? undefined : { width: dotSize, height: dotSize },
          { backgroundColor: dotColors(colors)[state] }
        ]}
      />
    </View>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  wrapper: {
    width: AGENT_STATE_DOT_SIZE,
    height: AGENT_STATE_DOT_SIZE,
    alignItems: 'center',
    justifyContent: 'center'
  },
  dot: { width: 6, height: 6, borderRadius: radii.pill },
  dashedRing: {
    width: 8,
    height: 8,
    borderRadius: radii.pill,
    borderWidth: 1.5,
    borderStyle: 'dashed',
    borderColor: colors.statusAmber
  }
}))
