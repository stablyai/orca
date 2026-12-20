import type { WebContents } from 'electron'

const wheelFits = new WeakMap<WebContents, number>()

export function setGuestCdpWheelFitScale(guest: WebContents, scale: number): void {
  if (scale === 1) {
    wheelFits.delete(guest)
  } else {
    wheelFits.set(guest, scale)
  }
}

const scales = new WeakMap<WebContents, { scale: number; epoch: number; detach: () => void }>()

export function setGuestCdpInputScale(guest: WebContents, scale: number, epoch: number): void {
  clearGuestCdpInputScale(guest)
  if (scale !== 1) {
    const detach = (): void => clearGuestCdpInputScale(guest)
    scales.set(guest, { scale, epoch, detach })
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
  sessionId: string | undefined,
  epoch: number
): Record<string, unknown> | undefined {
  if (!params || !method.startsWith('Input.')) {
    return params
  }
  const current = scales.get(guest)
  const scale = !sessionId && current?.epoch === epoch ? current.scale : 1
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
