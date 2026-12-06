import { ICON_STROKE } from '../../ui/icon'
import { Activity, MessageCircleQuestion } from 'lucide-react-native'
import { Animated, type ViewStyle } from 'react-native'
import { agentStateLabel, type AgentDotState } from '../../worktree/agent-lineage/agent-row-display'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { View } from '../../ui/primitives'
import type { UiColors } from '../../ui/theme/tokens'
import { useUiColors } from '../../ui/theme/use-ui-colors'
import { useReducedMotionEnabled } from '../../platform/accessibility/use-reduced-motion'
import { useWorkingRingRotation } from '../../components/motion/use-working-motion'

// Kept for rows outside the Paper move; Paper rows read `danger`.
export const AGENT_FAILURE_COLOR = '#ef4444'

const dotColors = (
  colors: UiColors
): Record<
  Exclude<
    AgentDotState,
    'working' | 'monitoring' | 'blocked' | 'waiting' | 'permission' | 'unverifiable'
  >,
  string
> => ({
  done: colors.success,
  interrupted: colors.mutedForeground,
  failed: colors.danger,
  unconfirmed: colors.warning,
  idle: colors.faintForeground
})
/** The dot's box, so rows can line text up past it. */
export const AGENT_STATE_DOT_SIZE = 10

export function AgentQuestionIcon({ size }: { size: number }) {
  const colors = useUiColors()
  return (
    <MessageCircleQuestion
      strokeWidth={ICON_STROKE}
      size={size}
      color={colors.warning}
      accessible={false}
      aria-hidden
    />
  )
}

/** Spins only while mounted, so idle rows hold no loop; Reduce Motion closes the gap, as desktop does. */
export function WorkingRing({ color, style }: { color: string; style: ViewStyle }) {
  // Unknown counts as reduced, the same as LoadingSpinner.
  const still = useReducedMotionEnabled() !== false
  const ring = useWorkingRingRotation(!still)
  return (
    <Animated.View
      ref={ring.ref}
      // One object, sides after the shorthand: react-native-web lets a later borderColor repaint the gap.
      style={[
        style,
        { borderColor: color, borderTopColor: still ? color : 'transparent' },
        still ? undefined : ring.style
      ]}
    />
  )
}

/** `unverifiable` is a child row's lost contact: desktop's dashed amber ring, a missing-evidence
 *  mark rather than a state claim. */
export function AgentStateDot({
  state,
  decorative = false
}: {
  state: AgentDotState
  decorative?: boolean
}) {
  const t = useMobileTranslation()
  const colors = useUiColors()
  const hidden = decorative
    ? {
        'aria-hidden': true,
        accessibilityElementsHidden: true,
        importantForAccessibility: 'no-hide-descendants' as const
      }
    : undefined

  if (state === 'working') {
    return (
      <View className={WRAPPER}>
        <WorkingRing color={colors.warning} style={DOT_RING} />
      </View>
    )
  }

  if (state === 'monitoring') {
    return (
      <View
        {...hidden}
        accessible={!decorative}
        className={WRAPPER}
        accessibilityLabel={
          decorative
            ? undefined
            : t('components.agentStateDot.monitoring', 'Monitoring background tasks')
        }
      >
        <Activity strokeWidth={ICON_STROKE} size={10} color={colors.warning} />
      </View>
    )
  }

  if (state === 'unverifiable') {
    return (
      <View
        {...hidden}
        className={WRAPPER}
        accessibilityLabel={
          decorative ? undefined : t('components.agentStateDot.unverifiable', 'No recent update')
        }
      >
        <View className="size-2 rounded-full border-[1.5px] border-dashed border-warning" />
      </View>
    )
  }

  if (state === 'blocked' || state === 'waiting' || state === 'permission') {
    return (
      <View
        {...hidden}
        accessible={!decorative}
        className={WRAPPER}
        accessibilityLabel={decorative ? undefined : agentStateLabel(state, t)}
      >
        <AgentQuestionIcon size={AGENT_STATE_DOT_SIZE} />
      </View>
    )
  }

  return (
    <View className={WRAPPER}>
      <View
        className="size-1.5 rounded-full"
        style={{ backgroundColor: dotColors(colors)[state] }}
      />
    </View>
  )
}

const WRAPPER = 'size-2.5 items-center justify-center'

// WorkingRing's Animated.View takes no className.
const DOT_RING: ViewStyle = { width: 6, height: 6, borderRadius: 9999, borderWidth: 1.5 }
