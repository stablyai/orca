import type { DICTATION_GRAPES } from '../../../src/shared/speech/dictation/dictation-audio-meter'

export type DictationGrape = (typeof DICTATION_GRAPES)[number]

/** How far a dot rises or falls at this level, in points. */
export function grapeLift(grape: DictationGrape, energy: number): number {
  'worklet'
  return energy * grape.lift * 2.5
}

/** A dot's scale at this level: its rest size plus its share of the level. */
export function grapeScale(grape: DictationGrape, energy: number): number {
  'worklet'
  return grape.base + energy * grape.response * 1.15
}

export function grapeDotStyle(dotSize: number, color: string) {
  return {
    width: dotSize,
    height: dotSize,
    borderRadius: dotSize / 2,
    backgroundColor: color,
    opacity: 0.85
  }
}
