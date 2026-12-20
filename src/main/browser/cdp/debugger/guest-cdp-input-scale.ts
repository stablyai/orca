import type { WebContents } from 'electron'
import {
  DEBUGGER_COMMAND_TIMEOUT_MS,
  runDebuggerCommandWithTimeout
} from '../screencast/browser-screencast-debugger-command'

const wheelFits = new WeakMap<WebContents, number>()

export function setGuestCdpWheelFitScale(guest: WebContents, scale: number): void {
  if (scale === 1) {
    wheelFits.delete(guest)
  } else {
    wheelFits.set(guest, scale)
  }
}

const scales = new WeakMap<WebContents, { scale: number; detach: () => void }>()
const writes = new WeakMap<WebContents, Promise<void>>()

export function runGuestCdpViewportOperation<T>(
  guest: WebContents,
  write: () => Promise<T>
): Promise<T> {
  const previous = writes.get(guest) ?? Promise.resolve()
  const pending = previous.then(write)
  const forget = (): void => {
    if (writes.get(guest) === settled) {
      writes.delete(guest)
    }
  }
  const settled = pending.then(forget, forget)
  writes.set(guest, settled)
  return pending
}

export function afterGuestCdpViewportWrites(
  guest: WebContents,
  send: () => Promise<unknown>,
  deadlineAt = Date.now() + DEBUGGER_COMMAND_TIMEOUT_MS
): Promise<unknown> {
  const waiting = writes.has(guest)
  const pending = runGuestCdpViewportOperation(guest, () => {
    if (Date.now() >= deadlineAt) {
      throw new Error('Timed out waiting for the browser viewport before input.')
    }
    return send()
  })
  return waiting
    ? runDebuggerCommandWithTimeout(
        'Input waiting for viewport',
        () => pending,
        deadlineAt - Date.now()
      )
    : pending
}

export function readGuestCdpInputScale(guest: WebContents): number {
  return scales.get(guest)?.scale ?? 1
}

export function setGuestCdpInputScale(guest: WebContents, scale: number): void {
  clearGuestCdpInputScale(guest)
  if (scale !== 1) {
    const detach = (): void => clearGuestCdpInputScale(guest)
    scales.set(guest, { scale, detach })
    guest.debugger.once('detach', detach)
  }
}

export function clearGuestCdpInputScale(guest: WebContents): void {
  const current = scales.get(guest)
  if (current) {
    guest.debugger.removeListener('detach', current.detach)
  }
  scales.delete(guest)
}

export function scaleGuestCdpInput(
  guest: WebContents,
  method: string,
  params: Record<string, unknown> | undefined,
  sessionId: string | undefined
): Record<string, unknown> | undefined {
  if (!params || !method.startsWith('Input.')) {
    return params
  }
  const scale = !sessionId ? readGuestCdpInputScale(guest) : 1
  const wheelFit =
    method === 'Input.dispatchMouseEvent' && params.type === 'mouseWheel'
      ? (wheelFits.get(guest) ?? 1)
      : 1
  if (scale === 1 && wheelFit === 1) {
    return params
  }
  if (!('x' in params) && !('y' in params) && !Array.isArray(params.touchPoints)) {
    return params
  }
  const scaled = { ...params }
  for (const key of ['x', 'y']) {
    if (typeof scaled[key] === 'number') {
      scaled[key] *= scale
    }
  }
  for (const key of ['deltaX', 'deltaY']) {
    if (typeof scaled[key] === 'number') {
      scaled[key] *= wheelFit
    }
  }
  if (Array.isArray(params.touchPoints)) {
    scaled.touchPoints = params.touchPoints.map((point) => {
      const next = { ...point }
      for (const key of ['x', 'y']) {
        if (typeof next[key] === 'number') {
          next[key] *= scale
        }
      }
      return next
    })
  }
  return scaled
}
