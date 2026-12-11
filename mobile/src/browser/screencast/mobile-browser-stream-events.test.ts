import { describe, expect, it, vi } from 'vitest'
import { handleBrowserScreencastEvent, type ScreencastEvent } from './mobile-browser-stream-events'

function deliverReady(addressFocused: boolean, initialAddress: string, tabUrl: string): string {
  let address = initialAddress
  handleBrowserScreencastEvent({
    addressFocusedRef: { current: addressFocused },
    busyRef: { current: true },
    clearStartupTimer: vi.fn(),
    event: { type: 'ready', tab: { url: tabUrl } } satisfies ScreencastEvent,
    lastZoomResetUrlRef: { current: 'about:blank' },
    resetBrowserZoomState: vi.fn(),
    setAddressValue: (next) => {
      address = typeof next === 'function' ? next(address) : next
    },
    setBusy: vi.fn(),
    setDialog: vi.fn(),
    setStreamStopped: vi.fn()
  })
  return address
}

describe('handleBrowserScreencastEvent ready', () => {
  it('keeps the address being typed when the blank tab becomes ready', () => {
    expect(deliverReady(true, 'https://example.test/first', 'about:blank')).toBe(
      'https://example.test/first'
    )
  })

  it('shows the host URL in an address field nobody is editing', () => {
    expect(deliverReady(false, '', 'https://example.test/host')).toBe('https://example.test/host')
  })
})
