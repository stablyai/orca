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
