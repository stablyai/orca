import { useEffect, useRef } from 'react'
import { View } from 'react-native'
import { DICTATION_GRAPES } from '../../../src/shared/speech/dictation/dictation-audio-meter'
import type { MobileDictationMeter } from './recording/mobile-dictation-meter'
import { grapeDotStyle, grapeLift, grapeScale } from './dictation-grape-motion'

/**
 * The nine dots on the page: each meter reading writes the dots' transforms straight to the DOM,
 * so the 20 readings a second cost nine style writes and no React render or animation-loop pass.
 */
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
  const dots = useRef<(HTMLElement | null)[]>([])
  useEffect(() => {
    const draw = (energy: number) => {
      DICTATION_GRAPES.forEach((grape, index) => {
        const dot = dots.current[index]
        if (dot) {
          dot.style.transform = `translateY(${grapeLift(grape, energy)}px) scale(${grapeScale(grape, energy)})`
        }
      })
    }
    // Reduce Motion holds the level at rest; clipping still tints.
    if (reduceMotion) {
      draw(0)
      return undefined
    }
    const follow = () => draw(meter.getSnapshot().level)
    follow()
    return meter.subscribe(follow)
  }, [meter, reduceMotion])
  // The style carries no transform, so a re-render for colour never undoes the last reading.
  return DICTATION_GRAPES.map((grape, index) => (
    <View
      key={grape.base}
      ref={(node) => {
        dots.current[index] = node instanceof HTMLElement ? node : null
      }}
      style={grapeDotStyle(dotSize, color)}
    />
  ))
}
