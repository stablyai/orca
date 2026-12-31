import { useEffect, useState } from 'react'
import {
  keyboardMotion,
  keyboardMotionMs,
  type KeyboardMotion
} from '../../platform/keyboard/keyboard-occlusion'
import { hostOs } from '../../platform/host-os'
import { cssTransition, type TransitionedProperty } from './css-transition'
import type { MotionCurve } from './sheet-motion-values'

/** The phone's own keyboard curve. */
export const KEYBOARD_CURVE: MotionCurve =
  hostOs() === 'android' ? [0.2, 0, 0, 1] : [0.38, 0.7, 0.125, 1]

const AT_REST: KeyboardMotion = { ms: 0, passedMs: 0 }

/** Beside a moving `keyboard`, a change to `to` moves with it; one that comes on its own lands at once. */
function useKeyboardTransition(properties: TransitionedProperty[], to: number, keyboard: number) {
  const [drawn, setDrawn] = useState({ to, keyboard, motion: AT_REST })
  const moved = drawn.keyboard !== keyboard
  if (moved || drawn.to !== to) {
    setDrawn({
      to,
      keyboard,
      motion: moved || drawn.motion.ms > 0 ? keyboardMotion(drawn.motion) : AT_REST
    })
  }
  const { ms, passedMs } = drawn.motion
  useEffect(() => {
    if (ms === 0) {
      return undefined
    }
    const landed = setTimeout(() => setDrawn((now) => ({ ...now, motion: AT_REST })), ms - passedMs)
    return () => clearTimeout(landed)
  }, [drawn.keyboard, ms, passedMs])
  return cssTransition(properties, ms, KEYBOARD_CURVE, passedMs)
}

/** What rests at the bottom rides the keyboard `lift` points up; spread it on a MotionView. */
export function useKeyboardFollow(lift: number, keyboard: number = lift) {
  return {
    transform: [{ translateY: -lift }],
    ...useKeyboardTransition(['transform'], lift, keyboard)
  }
}

/** True until what rode the keyboard up is back down. */
export function useRaisedByKeyboard(keyboardUp: boolean): boolean {
  const [raised, setRaised] = useState(keyboardUp)
  if (keyboardUp && !raised) {
    setRaised(true)
  }
  useEffect(() => {
    if (keyboardUp) {
      return undefined
    }
    const landed = setTimeout(() => setRaised(false), keyboardMotionMs())
    return () => clearTimeout(landed)
  }, [keyboardUp])
  return raised
}

/** The most a box over the keyboard may take, which changes as the keys come and go. */
export function useKeyboardCap(maxHeight: number, keyboard: number) {
  return { maxHeight, ...useKeyboardTransition(['maxHeight'], maxHeight, keyboard) }
}

/** What gives the keyboard room by its own `top` and `height`; only for a box whose content keeps its size. */
export function useKeyboardResize(covered: number, keyboard: number) {
  return useKeyboardTransition(['top', 'height'], covered, keyboard)
}
