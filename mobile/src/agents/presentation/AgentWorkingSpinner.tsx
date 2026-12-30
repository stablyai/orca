import { Animated, View, type ViewStyle } from 'react-native'
import Svg, { Path } from 'react-native-svg'
import {
  BOX,
  GRID_COLUMNS,
  GRID_ROWS,
  FRAMES,
  STILL
} from '../../../../src/shared/agent-status/presentation/agent-working-braille'
import { useWorkingBraille } from '../../components/motion/use-working-motion'
import { useReduceMotion } from '../../platform/accessibility/use-reduced-motion'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import { useAgentRowVisible, useAgentSpinnerActive } from './agent-spinner-visibility'

export const WORKING_BADGE_SIZE = 8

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
  const motion = useWorkingBraille(animate, size)
  const columns = reduced ? 1 : GRID_COLUMNS
  const rows = reduced ? 1 : GRID_ROWS
  const width = size * columns
  const height = size * rows
  return (
    <View
      aria-hidden
      style={[style, { width: size, height: size, overflow: 'hidden', direction: 'ltr' }]}
    >
      <Animated.View
        ref={motion.ref}
        style={[{ position: 'absolute', start: 0, top: 0, width, height }, motion.style]}
      >
        <Svg width={width} height={height} viewBox={`0 0 ${BOX * columns} ${BOX * rows}`}>
          <Path d={reduced ? STILL : FRAMES.lit} fill={colors.agentWorking} />
          {!reduced && <Path d={FRAMES.half} fill={colors.agentWorking} opacity={0.5} />}
        </Svg>
      </Animated.View>
    </View>
  )
}
