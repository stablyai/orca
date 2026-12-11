import { afterEach, describe, expect, it, vi } from 'vitest'
import { currentSoftKeyboardHeight, measuredSoftKeyboardHeight } from './keyboard-occlusion.web'

function stubViewport(scale: number): void {
  vi.stubGlobal('window', {
    innerHeight: 800,
    visualViewport: { height: 464, offsetTop: 0, scale }
  })
}

afterEach(() => {
  vi.unstubAllGlobals()
})

// #57720: pinch zoom hides the keyboard, so a caller must not read it as "no keyboard".
describe('measuredSoftKeyboardHeight', () => {
  it('measures the keyboard at 1x', () => {
    stubViewport(1)
    expect(measuredSoftKeyboardHeight()).toBe(336)
  })

  it('reports an unknown height while pinch-zoomed', () => {
    stubViewport(2)
    expect(measuredSoftKeyboardHeight()).toBeNull()
    expect(currentSoftKeyboardHeight()).toBe(0)
  })
})
