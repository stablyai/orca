import { Animated } from 'react-native'
import Svg, { Path } from 'react-native-svg'
import { SPINNER_TURN_MS } from '../../ui/motion'
import { useWorkingRingRotation } from '../motion/use-working-motion'

// Paper Progress › Spinner's eight spokes, clockwise from the top, fading behind the leading one.
const SPOKES = [
  { d: 'M10 5V1', opacity: 1 },
  { d: 'M13.54 6.46L16.36 3.64', opacity: 0.3 },
  { d: 'M15 10H19', opacity: 0.3 },
  { d: 'M13.54 13.54L16.36 16.36', opacity: 0.35 },
  { d: 'M10 15V19', opacity: 0.45 },
  { d: 'M6.46 13.54L3.64 16.36', opacity: 0.55 },
  { d: 'M5 10H1', opacity: 0.7 },
  { d: 'M6.46 6.46L3.64 3.64', opacity: 0.85 }
] as const

// Paper's spinner at the caller's size and colour: a turn every 500 ms, still turning under Reduce
// Motion because it carries status.
export function LoadingSpinner({
  size,
  color
}: {
  size: number
  color: string
}): React.JSX.Element {
  const ring = useWorkingRingRotation(true, SPINNER_TURN_MS)
  return (
    <Animated.View ref={ring.ref} style={ring.style}>
      <Svg width={size} height={size} viewBox="0 0 20 20">
        {SPOKES.map((spoke) => (
          <Path
            key={spoke.d}
            d={spoke.d}
            fill="none"
            stroke={color}
            strokeWidth={2}
            strokeLinecap="round"
            opacity={spoke.opacity}
          />
        ))}
      </Svg>
    </Animated.View>
  )
}
