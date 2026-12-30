import type {
  ComputerBatchRect,
  ComputerBatchResult,
  ComputerBatchStepEvent
} from '#shared/computer/computer-batch-types'
import {
  IDLE_COMPUTER_OVERLAY_STATE,
  type ComputerOverlayState
} from '#shared/computer/computer-overlay-types'

/** The display the overlay covers, in screen points. */
export type ComputerOverlayArea = ComputerBatchRect

function toLocal<T extends { x: number; y: number }>(value: T, area: ComputerOverlayArea): T {
  return { ...value, x: value.x - area.x, y: value.y - area.y }
}

export function overlayStateForBegin(
  run: { app?: string; say?: string; stepCount: number },
  options: { stopKey: boolean }
): ComputerOverlayState {
  return {
    ...IDLE_COMPUTER_OVERLAY_STATE,
    ...options,
    phase: 'running',
    ...(run.app ? { app: run.app } : {}),
    ...(run.say ? { say: run.say } : {}),
    step: { index: 0, count: run.stepCount, method: '' }
  }
}

export function overlayStateForStep(
  state: ComputerOverlayState,
  event: ComputerBatchStepEvent,
  area: ComputerOverlayArea
): ComputerOverlayState {
  const next: ComputerOverlayState = {
    ...state,
    phase: 'running',
    ...(event.app ? { app: event.app } : {}),
    step: { index: event.index, count: event.count, method: event.method }
  }
  if (!event.point) {
    // A keyboard step has no place on screen; the cursor stays where the last pointer step left it.
    delete next.highlight
    return next
  }
  next.cursor = toLocal(event.point, area)
  next.targetSeq = state.targetSeq + 1
  if (event.frame) {
    next.highlight = toLocal(event.frame, area)
  } else {
    delete next.highlight
  }
  return next
}

export function overlayStateForEnd(
  state: ComputerOverlayState,
  result: ComputerBatchResult | null
): ComputerOverlayState {
  const next: ComputerOverlayState = { ...state }
  delete next.approval
  delete next.highlight
  if (!result || (result.stoppedAt !== undefined && !result.interrupted)) {
    return { ...next, phase: 'failed' }
  }
  return { ...next, phase: result.interrupted ? 'stopped' : 'done' }
}

/** Two presses of the stop key close together mean stop; one alone may be the user's own Esc. */
export function createDoublePressDetector(windowMs = 600): (nowMs: number) => boolean {
  let last = Number.NEGATIVE_INFINITY
  return (nowMs) => {
    const isSecond = nowMs - last <= windowMs
    last = isSecond ? Number.NEGATIVE_INFINITY : nowMs
    return isSecond
  }
}
