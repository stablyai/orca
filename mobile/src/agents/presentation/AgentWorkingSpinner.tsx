import { Animated, View, type ViewStyle } from 'react-native'
import Svg, { Path } from 'react-native-svg'
import {
  BOX,
  GRID_COLUMNS,
  GRID_ROWS,
  FRAMES,
  STILL
} from '../../../../src/shared/agent-status/presentation/agent-working-braille'
import { useWorkingBraille, useWorkingPulse } from '../../components/motion/use-working-motion'
import { useReduceMotion } from '../../platform/accessibility/use-reduced-motion'
import { radii } from '../../theme/mobile-theme'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import { useAgentRowVisible, useAgentSpinnerActive } from './agent-spinner-visibility'

export function AgentWorkingSpinner({
  size,
  style,
  paused,
  visibilityKey
}: {
  size: number
  style?: ViewStyle
  paused?: boolean
  visibilityKey?: string
}) {
  const colors = useMobileColors()
  const active = useAgentSpinnerActive()
  const visible = useAgentRowVisible(visibilityKey)
  const reduced = useReduceMotion()
  const animate = active && visible && !paused && !reduced
  return (
    <View
      aria-hidden
      style={[
        style,
        {
          width: size,
          height: size,
          overflow: 'hidden',
          direction: 'ltr',
          alignItems: 'center',
          justifyContent: 'center'
        }
      ]}
    >
      {size < 8 ? (
        <PulseDot active={animate} color={colors.agentWorking} />
      ) : (
        <Braille size={size} color={colors.agentWorking} active={animate} reduced={reduced} />
      )}
    </View>
  )
}

function PulseDot({ active, color }: { active: boolean; color: string }) {
  const pulse = useWorkingPulse(active)
  return (
    <Animated.View
      ref={pulse.ref}
      style={[
        { width: 5, height: 5, borderRadius: radii.pill, backgroundColor: color },
        pulse.style
      ]}
    />
  )
}

function Braille({
  size,
  color,
  active,
  reduced
}: {
  size: number
  color: string
  active: boolean
  reduced: boolean
}) {
  const motion = useWorkingBraille(active, size)
  const columns = reduced ? 1 : GRID_COLUMNS
  const rows = reduced ? 1 : GRID_ROWS
  return (
    <Animated.View
      ref={motion.ref}
      style={[
        { position: 'absolute', start: 0, top: 0, width: size * columns, height: size * rows },
        motion.style
      ]}
    >
      <Svg
        width={size * columns}
        height={size * rows}
        viewBox={`0 0 ${BOX * columns} ${BOX * rows}`}
      >
        <Path d={reduced ? STILL : FRAMES.lit} fill={color} />
        {!reduced && <Path d={FRAMES.half} fill={color} opacity={0.5} />}
      </Svg>
    </Animated.View>
  )
}
