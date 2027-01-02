import { useState } from 'react'
import { StyleSheet } from 'react-native'
import Animated, { useAnimatedStyle } from 'react-native-reanimated'
import { useEased } from './use-eased'

type Spot = { x: number; y: number; down?: boolean }

/** Where the demonstration touches the screen; `null` lifts it, and it fades where it was. */
export function SceneFinger({ at }: { at: Spot | null }) {
  const [last, setLast] = useState(at)
  if (at !== null && at !== last) {
    setLast(at)
  }
  const x = useEased(last?.x ?? 0, { moving: at !== null, ms: 560 })
  const y = useEased(last?.y ?? 0, { moving: at !== null, ms: 560 })
  const shown = useEased(at ? 1 : 0, { moving: true, ms: 220 })
  const press = useEased(at?.down ? 0.82 : 1, { moving: true, ms: 200 })
  const style = useAnimatedStyle(
    () => ({
      opacity: shown.get(),
      transform: [{ translateX: x.get() }, { translateY: y.get() }, { scale: press.get() }]
    }),
    [shown, x, y, press]
  )
  return <Animated.View pointerEvents="none" style={[styles.finger, style]} />
}

const SIZE = 44
const styles = StyleSheet.create({
  finger: {
    position: 'absolute',
    left: -SIZE / 2,
    top: -SIZE / 2,
    width: SIZE,
    height: SIZE,
    borderRadius: SIZE / 2,
    borderWidth: 1.5,
    borderColor: 'rgba(255, 255, 255, 0.9)',
    // Grey, so it shows over white rows and black ones.
    backgroundColor: 'rgba(120, 120, 128, 0.5)',
    boxShadow: '0 2px 10px rgba(0, 0, 0, 0.3)'
  }
})
