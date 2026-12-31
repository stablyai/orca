import { NATIVE_CHAT_RAIL_TICK_PITCH_PX } from './native-chat-message-rail-items'

// Project equally spaced marks on a cylinder. The hit boxes use the same arc as the ink.
const HALF_ARC = 1.06
export function railWheelHeight(count: number): number {
  return count * NATIVE_CHAT_RAIL_TICK_PITCH_PX
}

export function railWheelY(slot: number, count: number): number {
  const half = railWheelHeight(count) / 2
  const angle = ((slot * 2) / count - 1) * HALF_ARC
  return half * (1 + Math.sin(angle) / Math.sin(HALF_ARC))
}

export function railWheelDepth(slot: number, count: number): number {
  return Math.cos((((slot + 0.5) * 2) / count - 1) * HALF_ARC)
}

const WHEEL_STEP_PX = 48
const NOTCH_DELTA = 120

/** Line wheels and Chromium mouse notches advance whole prompts, trackpads retain substeps. */
export function railWheelSteps(event: WheelEvent, pageSize: number): number {
  const { deltaMode, deltaY } = event
  if (deltaMode === WheelEvent.DOM_DELTA_PAGE) {
    return deltaY * pageSize
  }
  if (deltaMode === WheelEvent.DOM_DELTA_LINE) {
    return Math.sign(deltaY) * Math.max(1, Math.round(Math.abs(deltaY) / 3))
  }
  if ('wheelDeltaY' in event && typeof event.wheelDeltaY === 'number') {
    const notches = Math.abs(event.wheelDeltaY) / NOTCH_DELTA
    if (notches > 0 && Number.isInteger(notches)) {
      return Math.sign(deltaY) * notches
    }
  }
  return deltaY / WHEEL_STEP_PX
}
