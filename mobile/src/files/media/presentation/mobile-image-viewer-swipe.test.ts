import { describe, expect, it } from 'vitest'
import {
  moveMobileImageViewerSwipe,
  releaseMobileImageViewerSwipe,
  startMobileImageViewerSwipe
} from './mobile-image-viewer-swipe'

describe('image viewer swipe release', () => {
  it('keeps a horizontal gesture from dismissing the viewer after a diagonal turn', () => {
    const start = startMobileImageViewerSwipe({ x: 0, y: 0, at: 0 })
    const horizontal = moveMobileImageViewerSwipe(start, { x: -35, y: 2, at: 50 }, 10)
    const diagonal = moveMobileImageViewerSwipe(horizontal, { x: -80, y: 140, at: 200 }, 10)
    expect(releaseMobileImageViewerSwipe(diagonal, 205)).toBe('next')
  })

  it('uses a recent flick but ignores the same short drag after the finger stops', () => {
    const start = startMobileImageViewerSwipe({ x: 0, y: 0, at: 0 })
    const flick = moveMobileImageViewerSwipe(start, { x: 2, y: 32, at: 40 }, 10)
    const release = moveMobileImageViewerSwipe(flick, { x: 2, y: 33, at: 45 }, 10, true)
    expect(releaseMobileImageViewerSwipe(release, 45)).toBe('dismiss')
    expect(releaseMobileImageViewerSwipe(flick, 180)).toBeNull()
  })
})
