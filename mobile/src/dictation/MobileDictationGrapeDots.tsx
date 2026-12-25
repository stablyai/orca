import { useEffect } from 'react'
import Animated, {
  useAnimatedStyle,
  useSharedValue,
  type SharedValue
} from 'react-native-reanimated'
import { DICTATION_GRAPES } from '../../../src/shared/speech/dictation/dictation-audio-meter'
import type { MobileDictationMeter } from './recording/mobile-dictation-meter'
import { grapeDotStyle, grapeLift, grapeScale, type DictationGrape } from './dictation-grape-motion'

/** The nine dots, moved by the meter's level on the UI thread; React renders only for colour. */
export function MobileDictationGrapeDots({
  meter,
  dotSize,
  color,
  reduceMotion
}: {
  meter: MobileDictationMeter
  dotSize: number
  color: string
  reduceMotion: boolean
}) {
  const energy = useSharedValue(0)
  useEffect(() => {
    // Reduce Motion holds the level at rest; clipping still tints.
    if (reduceMotion) {
      energy.value = 0
      return undefined
    }
    const follow = () => {
      energy.value = meter.getSnapshot().level
    }
    follow()
    return meter.subscribe(follow)
  }, [energy, meter, reduceMotion])
  // A fixed list whose rest sizes all differ, so each size names its dot.
  return DICTATION_GRAPES.map((grape) => (
    <GrapeDot key={grape.base} grape={grape} energy={energy} dotSize={dotSize} color={color} />
  ))
}

function GrapeDot({
  grape,
  energy,
  dotSize,
  color
}: {
  grape: DictationGrape
  energy: SharedValue<number>
  dotSize: number
  color: string
}) {
  const motion = useAnimatedStyle(
    () => ({
      transform: [
        { translateY: grapeLift(grape, energy.value) },
        { scale: grapeScale(grape, energy.value) }
      ]
    }),
    [energy, grape]
  )
  return <Animated.View style={[grapeDotStyle(dotSize, color), motion]} />
}
