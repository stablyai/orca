import { describe, expect, it } from 'vitest'
import { resolvePetMotionState } from './pet-animation'

const SINGLE_FRAME_ANIMATIONS = { idle: { row: 0, frames: 1 } }
const MULTI_FRAME_ANIMATIONS = { idle: { row: 0, frames: 4 } }

describe('resolvePetMotionState', () => {
  it('bobs static and single-frame pets in auto mode but not multi-frame sprites', () => {
    expect(
      resolvePetMotionState({
        bobMode: 'auto',
        animations: undefined,
        documentVisible: true,
        reducedMotion: false,
        dragging: false,
        dragAnimation: null
      })
    ).toEqual({ shouldBob: true, bobAnimate: true, spriteAnimate: true })

    expect(
      resolvePetMotionState({
        bobMode: 'auto',
        animations: SINGLE_FRAME_ANIMATIONS,
        documentVisible: true,
        reducedMotion: false,
        dragging: false,
        dragAnimation: null
      })
    ).toEqual({ shouldBob: true, bobAnimate: true, spriteAnimate: true })

    expect(
      resolvePetMotionState({
        bobMode: 'auto',
        animations: MULTI_FRAME_ANIMATIONS,
        documentVisible: true,
        reducedMotion: false,
        dragging: false,
        dragAnimation: null
      })
    ).toEqual({ shouldBob: false, bobAnimate: false, spriteAnimate: true })
  })

  it('bobs both single- and multi-frame pets in on mode when motion is allowed', () => {
    expect(
      resolvePetMotionState({
        bobMode: 'on',
        animations: SINGLE_FRAME_ANIMATIONS,
        documentVisible: true,
        reducedMotion: false,
        dragging: false,
        dragAnimation: null
      })
    ).toEqual({ shouldBob: true, bobAnimate: true, spriteAnimate: true })

    expect(
      resolvePetMotionState({
        bobMode: 'on',
        animations: MULTI_FRAME_ANIMATIONS,
        documentVisible: true,
        reducedMotion: false,
        dragging: false,
        dragAnimation: null
      })
    ).toEqual({ shouldBob: true, bobAnimate: true, spriteAnimate: true })
  })

  it('pauses bobbing in on mode when reduced motion is enabled or the document is hidden', () => {
    expect(
      resolvePetMotionState({
        bobMode: 'on',
        animations: MULTI_FRAME_ANIMATIONS,
        documentVisible: true,
        reducedMotion: true,
        dragging: false,
        dragAnimation: null
      })
    ).toEqual({ shouldBob: true, bobAnimate: false, spriteAnimate: false })

    expect(
      resolvePetMotionState({
        bobMode: 'on',
        animations: MULTI_FRAME_ANIMATIONS,
        documentVisible: false,
        reducedMotion: false,
        dragging: false,
        dragAnimation: null
      })
    ).toEqual({ shouldBob: true, bobAnimate: false, spriteAnimate: false })
  })

  it('pauses bobbing in on mode while dragging and preserves horizontal drag sprite playback', () => {
    expect(
      resolvePetMotionState({
        bobMode: 'on',
        animations: MULTI_FRAME_ANIMATIONS,
        documentVisible: true,
        reducedMotion: false,
        dragging: true,
        dragAnimation: null
      })
    ).toEqual({ shouldBob: true, bobAnimate: false, spriteAnimate: false })

    expect(
      resolvePetMotionState({
        bobMode: 'on',
        animations: MULTI_FRAME_ANIMATIONS,
        documentVisible: true,
        reducedMotion: false,
        dragging: true,
        dragAnimation: 'running-right'
      })
    ).toEqual({ shouldBob: true, bobAnimate: false, spriteAnimate: true })
  })

  it('disables bobbing in off mode while keeping sprite playback enabled', () => {
    expect(
      resolvePetMotionState({
        bobMode: 'off',
        animations: undefined,
        documentVisible: true,
        reducedMotion: false,
        dragging: false,
        dragAnimation: null
      })
    ).toEqual({ shouldBob: false, bobAnimate: false, spriteAnimate: true })

    expect(
      resolvePetMotionState({
        bobMode: 'off',
        animations: MULTI_FRAME_ANIMATIONS,
        documentVisible: true,
        reducedMotion: false,
        dragging: false,
        dragAnimation: null
      })
    ).toEqual({ shouldBob: false, bobAnimate: false, spriteAnimate: true })
  })
})
