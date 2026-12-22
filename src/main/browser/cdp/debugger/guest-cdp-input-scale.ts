import type { WebContents } from 'electron'
import { BrowserError } from '../../browser-error'
import { rendererPublicationThrottle } from '../../../window/visibility/renderer-publication-throttle'
export class GuestCdpInputPendingError extends BrowserError {}
const wheelFits = new WeakMap<WebContents, number>()
export function setGuestCdpWheelFitScale(guest: WebContents, scale: number): void {
  wheelFits.set(guest, scale)
}
export type Confirmation = { ready: boolean }
export type Owner = {
  disposed?: boolean
  resetSubmitted?: boolean
  recover?: (isCurrent: () => boolean, sharedReset?: Confirmation) => void
}
type Scale = {
  scale: number
  confirmation: Confirmation
  reset: boolean
  failed?: Scale
  detach?: () => void
  owner?: Owner
}
const scales = new WeakMap<WebContents, Scale>()
export async function submitGuestCdpInputScale<T>(
  guest: WebContents,
  scale: number,
  send: () => Promise<T>,
  owner?: Owner,
  reset = false,
  sharedReset?: Confirmation
): Promise<T> {
  if (owner?.disposed && !reset) {
    throw new Error('Browser stream ended.')
  }
  let before: Scale = scales.get(guest) ?? { scale: 1, confirmation: { ready: true }, reset: false }
  const attempt = {
    scale,
    confirmation:
      reset && sharedReset
        ? sharedReset
        : { ready: before.confirmation.ready && before.scale === scale },
    owner,
    reset
  }
  if (owner) {
    owner.resetSubmitted = reset
  }
  rememberScale(guest, attempt)
  try {
    const result = await send()
    attempt.confirmation.ready = true
    if (reset) {
      attempt.owner = undefined
    }
    return result
  } catch (error) {
    Object.assign(attempt, { failed: before })
    if (scales.get(guest) === attempt) {
      while (before.failed) {
        before = before.failed
      }
      rememberScale(guest, before)
    }
    throw error
  }
}
function rememberScale(guest: WebContents, state: Scale): void {
  clearGuestCdpInputScale(guest)
  state.detach = (): void => clearGuestCdpInputScale(guest)
  scales.set(guest, state)
  guest.debugger.once('detach', state.detach)
  recoverGuestCdpScale(guest)
}
// Pending metrics supersede earlier writes. Rejected commands restore the prior token.
export const guestMetricsToken = (guest: WebContents): object | undefined => scales.get(guest)
export const guestOwner = (guest: WebContents): Owner | undefined => scales.get(guest)?.owner
export function ownsGuestCdpMetrics(guest: WebContents, owner: Owner): boolean {
  const current = scales.get(guest)
  return current?.owner === owner && !current.reset
}
export function recoverGuestCdpScale(guest: WebContents): void {
  const current = scales.get(guest)
  const owner = current?.owner
  if (owner?.disposed && owner.recover) {
    const recover = owner.recover
    owner.recover = undefined
    recover(
      () => {
        if (scales.get(guest) === current && current?.owner === owner) {
          return true
        }
        owner.recover = recover
        if (guestOwner(guest) === owner) {
          recoverGuestCdpScale(guest)
        }
        return false
      },
      current?.reset ? current.confirmation : undefined
    )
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
    current?.confirmation.ready === false &&
    ('x' in params ||
      'y' in params ||
      (Array.isArray(params.touchPoints) && params.touchPoints.length > 0)) &&
    !(
      offPage &&
      (params.button ?? 'none') === 'none' &&
      params.type === 'mouseMoved' &&
      !params.buttons
    )
  ) {
    throw new GuestCdpInputPendingError(
      'browser_cdp_error',
      'The browser viewport is changing; retry the pointer input.'
    )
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
  const scale = current?.confirmation.ready ? current.scale : 1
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
  for (const key of ['x', 'y', 'deltaX', 'deltaY']) {
    if (typeof scaled[key] === 'number') {
      scaled[key] *= key.startsWith('delta') ? wheelFit : scale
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
