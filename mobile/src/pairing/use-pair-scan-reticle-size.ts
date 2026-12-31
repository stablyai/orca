import { useCallback, useState } from 'react'
import type { LayoutChangeEvent } from 'react-native'
import * as reticle from './pairing-scan-reticle-dimensions'

/** The QR guide's side, from the camera's measured bounds. */
export function usePairScanReticleSize() {
  const [cameraBounds, setCameraBounds] = useState({ width: 0, height: 0 })
  const measureCamera = useCallback((event: LayoutChangeEvent) => {
    const { width, height } = event.nativeEvent.layout
    const nextBounds = {
      width: Math.round(width),
      height: Math.round(height)
    }
    setCameraBounds((currentBounds) =>
      currentBounds.width === nextBounds.width && currentBounds.height === nextBounds.height
        ? currentBounds
        : nextBounds
    )
  }, [])
  // Keep QR guide square even on rectangular iPad previews.
  const reticleSize = Math.min(
    Math.round(Math.min(cameraBounds.width, cameraBounds.height) * reticle.SCALE),
    reticle.MAX_SIZE
  )
  return { reticleSize, measureCamera }
}
