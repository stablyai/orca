import type { WebContents } from 'electron'
import { BrowserError } from '../../browser-error'
import { rendererPublicationThrottle } from '../../../window/visibility/renderer-publication-throttle'

const wheelFits = new WeakMap<WebContents, number>()

export function setGuestCdpWheelFitScale(guest: WebContents, scale: number): void {
  if (scale === 1) {
    wheelFits.delete(guest)
  } else {
    wheelFits.set(guest, scale)
  }
}

type InputScale = { scale: number; confirmed: boolean; failed?: InputScale; detach?: () => void }
const scales = new WeakMap<WebContents, InputScale>()

export async function submitGuestCdpInputScale<T>(
  guest: WebContents,
  scale: number,
  send: () => Promise<T>
): Promise<T> {
  const before = scales.get(guest) ?? { scale: 1, confirmed: true }
  const attempt = { scale, confirmed: before.confirmed && before.scale === scale }
  rememberScale(guest, attempt)
  try {
    const result = await send()
    attempt.confirmed = true
    if (scales.get(guest) === attempt && scale === 1) {
      clearGuestCdpInputScale(guest)
    }
    return result
  } catch (error) {
    Object.assign(attempt, { failed: before })
    if (scales.get(guest) === attempt) {
      rememberScale(guest, previousScale(before))
    }
    throw error
  }
}

function previousScale(state: InputScale): InputScale {
  while (state.failed) {
    state = state.failed
  }
  return state
}

function rememberScale(guest: WebContents, state: InputScale): void {
  clearGuestCdpInputScale(guest)
  if (state.scale !== 1 || !state.confirmed) {
    state.detach = (): void => clearGuestCdpInputScale(guest)
    scales.set(guest, state)
    guest.debugger.once('detach', state.detach)
  }
}

export function clearGuestCdpInputScale(guest: WebContents): void {
  const current = scales.get(guest)
  if (current?.detach) {
    guest.debugger.removeListener('detach', current.detach)
  }
  scales.delete(guest)
}

export function prepareGuestCdpInput(
  guest: WebContents,
  method: string,
  params: Record<string, unknown> | undefined,
  sessionId?: string
): Record<string, unknown> | undefined {
  if (!params || !method.startsWith('Input.')) {
    return params
  }
  if (
    method === 'Input.dispatchMouseEvent' &&
    params.type === 'mouseWheel' &&
    wheelFits.get(guest) === 0
  ) {
    // A retry wakes a hidden owner even if its previous fit acknowledgment missed the paint hold.
    if (guest.hostWebContents) {
      const release = rendererPublicationThrottle.acquire(guest.hostWebContents)
      setTimeout(release, 500)
    }
    throw new BrowserError(
      'browser_cdp_error',
      'The browser pane is fitting; retry the wheel input.'
    )
  }
  const offPage =
    sessionId === undefined &&
    method === 'Input.dispatchMouseEvent' &&
    typeof params.x === 'number' &&
    params.x < 0 &&
    typeof params.y === 'number' &&
    params.y < 0
  if (offPage && params.type === 'mouseReleased') {
    return { ...params, x: -1, y: -1, button: 'none', clickCount: 0 }
  }
  const current = !sessionId ? scales.get(guest) : undefined
  if (
    current?.confirmed === false &&
    ('x' in params ||
      'y' in params ||
      (Array.isArray(params.touchPoints) && params.touchPoints.length > 0))
  ) {
    if (!(
      offPage &&
      (params.button ?? 'none') === 'none' &&
      params.type === 'mouseMoved' &&
      !params.buttons
    )) {
      throw new BrowserError(
        'browser_cdp_error',
        'The browser viewport is changing; retry the pointer input.'
      )
    }
  }
  return params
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
  params = prepareGuestCdpInput(guest, method, params, sessionId)!
  const current = !sessionId ? scales.get(guest) : undefined
  const scale = current?.confirmed ? current.scale : 1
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
