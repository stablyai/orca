// Zoom in only: below actual size, narrow pages float in empty space.
const ARTIFACT_ZOOM_LEVELS = [1, 1.25, 1.5, 1.75, 2, 2.5, 3] as const

export const ARTIFACT_ZOOM_MIN = 1
export const ARTIFACT_ZOOM_MAX = 3

/** The next browser-style zoom stop in `direction`, or the bound at either end. */
export function stepArtifactZoom(
  zoom: number,
  direction: 1 | -1,
  max: number = ARTIFACT_ZOOM_MAX
): number {
  const next =
    direction === 1
      ? ARTIFACT_ZOOM_LEVELS.find((level) => level > zoom + 0.001 && level <= max)
      : ARTIFACT_ZOOM_LEVELS.findLast((level) => level < zoom - 0.001)
  return next ?? (direction === 1 ? max : ARTIFACT_ZOOM_MIN)
}

export function clampArtifactZoom(zoom: number, previous: number): number {
  const clamped = Math.min(ARTIFACT_ZOOM_MAX, Math.max(ARTIFACT_ZOOM_MIN, zoom))
  // Snap to actual size only on the way out, so a pinch lands on 100% but slow zoom-in deltas still accumulate.
  return clamped < previous && Math.abs(clamped - 1) < 0.02 ? 1 : clamped
}
