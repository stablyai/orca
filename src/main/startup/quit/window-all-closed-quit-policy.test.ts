import { describe, expect, it } from 'vitest'
import { closingWindowQuitsApp } from './window-all-closed-quit-policy'

describe('closingWindowQuitsApp', () => {
  it('returns true on Linux and Windows when no other window remains open', () => {
    expect(
      closingWindowQuitsApp({
        platform: 'linux',
        isServeMode: false,
        hasOpenedMainWindow: true,
        otherOpenWindowCount: 0
      })
    ).toBe(true)
    expect(
      closingWindowQuitsApp({
        platform: 'win32',
        isServeMode: false,
        hasOpenedMainWindow: true,
        otherOpenWindowCount: 0
      })
    ).toBe(true)
  })

  it('returns false when another window is still open', () => {
    expect(
      closingWindowQuitsApp({
        platform: 'linux',
        isServeMode: false,
        hasOpenedMainWindow: true,
        otherOpenWindowCount: 1
      })
    ).toBe(false)
  })

  it('returns false on macOS even when closing the last window', () => {
    expect(
      closingWindowQuitsApp({
        platform: 'darwin',
        isServeMode: false,
        hasOpenedMainWindow: true,
        otherOpenWindowCount: 0
      })
    ).toBe(false)
  })

  it('returns false in serve mode or before the first main window has opened', () => {
    expect(
      closingWindowQuitsApp({
        platform: 'linux',
        isServeMode: true,
        hasOpenedMainWindow: true,
        otherOpenWindowCount: 0
      })
    ).toBe(false)
    expect(
      closingWindowQuitsApp({
        platform: 'win32',
        isServeMode: false,
        hasOpenedMainWindow: false,
        otherOpenWindowCount: 0
      })
    ).toBe(false)
  })
})
