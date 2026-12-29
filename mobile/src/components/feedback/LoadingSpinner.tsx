import { Animated } from 'react-native'
import { Hourglass, LoaderCircle } from 'lucide-react-native'
import { useReduceMotion } from '../../platform/accessibility/use-reduced-motion'
import { useWorkingRingRotation } from '../motion/use-working-motion'

// Match desktop one-second spinner; reduced motion uses distinct working icon so frozen circle does not look stuck.
export function LoadingSpinner({
  size,
  color
}: {
  size: number
  color: string
}): React.JSX.Element {
  const reducedMotion = useReduceMotion()
  const ring = useWorkingRingRotation(!reducedMotion)
  if (reducedMotion) {
    return <Hourglass size={size} color={color} strokeWidth={2} />
  }
  return (
    <Animated.View ref={ring.ref} style={ring.style}>
      <LoaderCircle size={size} color={color} strokeWidth={2} />
    </Animated.View>
  )
}
