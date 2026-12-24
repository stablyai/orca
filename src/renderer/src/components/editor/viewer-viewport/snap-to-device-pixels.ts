import type { PanZoomPoint } from '../../../../../shared/document-preview/pan-zoom-view'

/** Between device pixels an unscaled image is resampled and blurs; other scales are resampled anyway. */
export function snapToDevicePixels(offset: PanZoomPoint, scale: number): PanZoomPoint {
  const ratio = window.devicePixelRatio
  const devicePixelsPerUnit = scale * ratio
  const wholeUnits = Math.round(devicePixelsPerUnit)
  // `fitScale * (1 / fitScale)` can miss 1 by a rounding error.
  if (wholeUnits < 1 || Math.abs(devicePixelsPerUnit - wholeUnits) > 1e-6) {
    return offset
  }
  return {
    x: Math.round(offset.x * ratio) / ratio,
    y: Math.round(offset.y * ratio) / ratio
  }
}
