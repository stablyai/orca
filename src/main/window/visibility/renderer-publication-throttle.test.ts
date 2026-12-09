import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { RendererPublicationThrottle } from './renderer-publication-throttle'

describe('RendererPublicationThrottle restore', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  // Electron dereferences an offscreen page's missing native window in isFocused and crashes Linux main.
  it('re-throttles an offscreen page without asking its focus or capturing it', () => {
    const throttling: boolean[] = []
    const page = {
      isOffscreen: () => true,
      isDestroyed: () => false,
      isFocused: vi.fn(() => false),
      setBackgroundThrottling: (allowed: boolean) => {
        throttling.push(allowed)
      },
      capturePage: vi.fn(() => Promise.resolve())
    }
    new RendererPublicationThrottle().acquire(page)()
    vi.runAllTimers()
    expect(throttling).toEqual([false, true])
    expect(page.isFocused).not.toHaveBeenCalled()
    expect(page.capturePage).not.toHaveBeenCalled()
  })
})
