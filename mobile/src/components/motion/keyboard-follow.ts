import { useEffect, useState } from 'react'
import { keyboardMotionMs } from '../../platform/keyboard/keyboard-occlusion'
import { hostOs } from '../../platform/host-os'
import { cssTransition } from './css-transition'
import type { MotionCurve } from './sheet-motion-values'

/** The phone's own keyboard curve. */
export const KEYBOARD_CURVE: MotionCurve =
  hostOs() === 'android' ? [0.2, 0, 0, 1] : [0.38, 0.7, 0.125, 1]

/** Beside a moving `keyboard`, how long a change to `to` takes; one that comes on its own lands at once. */
function useKeyboardMotionMs(to: number, keyboard: number): number {
  const [drawn, setDrawn] = useState({ to, keyboard, ms: 0 })
  const moved = drawn.keyboard !== keyboard
  if (moved || drawn.to !== to) {
    setDrawn({ to, keyboard, ms: moved ? keyboardMotionMs() : drawn.ms })
  }
  useEffect(() => {
    if (drawn.ms === 0) {
      return undefined
    }
    const landed = setTimeout(() => setDrawn((now) => ({ ...now, ms: 0 })), drawn.ms)
    return () => clearTimeout(landed)
  }, [drawn.keyboard, drawn.ms])
  return drawn.ms
}

/** What rests at the bottom rides the keyboard `lift` points up; spread it on a MotionView. */
export function useKeyboardFollow(lift: number, keyboard: number = lift) {
  return {
    transform: [{ translateY: -lift }],
    ...cssTransition(['transform'], useKeyboardMotionMs(lift, keyboard), KEYBOARD_CURVE)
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

/** What gives the keyboard room by its own `top` and `height`; only for a box whose content keeps its size. */
export function useKeyboardResize(covered: number, keyboard: number) {
  return cssTransition(['top', 'height'], useKeyboardMotionMs(covered, keyboard), KEYBOARD_CURVE)
}
