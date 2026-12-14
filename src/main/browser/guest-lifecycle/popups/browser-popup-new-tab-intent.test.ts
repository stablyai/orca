import { describe, expect, it } from 'vitest'
import type { ObservedBrowserGuestGesture } from '../input/browser-guest-input-gesture'
import {
  isBrowserTabPopupRequest,
  isNewBrowserTabPopupIntent,
  isOAuthAuthorizationUrl,
  waitsForPopupOpener
} from './browser-popup-new-tab-intent'
import { hasExplicitBrowserPopupWindowFeatures } from './browser-popup-window-features'

const desktopGesture: ObservedBrowserGuestGesture = {
  byAgent: false,
  fromThisDesktop: true,
  systemBrowserChord: false
}

const request = (overrides: Partial<Parameters<typeof isBrowserTabPopupRequest>[0]> = {}) => ({
  frameName: '',
  disposition: 'new-window',
  ...overrides
})

describe('hasExplicitBrowserPopupWindowFeatures', () => {
  it('treats only window geometry as an explicit popup request', () => {
    expect(hasExplicitBrowserPopupWindowFeatures()).toBe(false)
    expect(hasExplicitBrowserPopupWindowFeatures('')).toBe(false)
    expect(hasExplicitBrowserPopupWindowFeatures('noopener')).toBe(false)
    expect(hasExplicitBrowserPopupWindowFeatures('noreferrer')).toBe(false)
    expect(hasExplicitBrowserPopupWindowFeatures('width=500,height=400')).toBe(true)
    expect(hasExplicitBrowserPopupWindowFeatures('left=10')).toBe(true)
  })
})

describe('isBrowserTabPopupRequest', () => {
  it('admits featureless new-window opens alongside tab dispositions', () => {
    expect(isBrowserTabPopupRequest(request({ disposition: 'foreground-tab' }))).toBe(true)
    expect(isBrowserTabPopupRequest(request({ disposition: 'background-tab' }))).toBe(true)
    expect(isBrowserTabPopupRequest(request())).toBe(true)
    expect(isBrowserTabPopupRequest(request({ features: 'noopener' }))).toBe(true)
    expect(isBrowserTabPopupRequest(request({ features: 'width=500' }))).toBe(false)
    expect(isBrowserTabPopupRequest(request({ features: 'top=10' }))).toBe(false)
    expect(isBrowserTabPopupRequest(request({ frameName: 'popup' }))).toBe(false)
  })
})

describe('waitsForPopupOpener and isNewBrowserTabPopupIntent', () => {
  const video = { url: 'https://example.com/watch?v=1' }
  const oauth = {
    url: 'https://auth.example.com/authorize?client_id=abc&redirect_uri=https://app.example.com/cb&response_type=code'
  }

  it('waits for the child opener on featureless new-window opens from this desktop', () => {
    expect(waitsForPopupOpener({ ...video, ...request() }, desktopGesture)).toBe(true)
    expect(
      waitsForPopupOpener(
        { ...video, ...request({ disposition: 'foreground-tab' }) },
        desktopGesture
      )
    ).toBe(true)
    expect(
      waitsForPopupOpener({ ...video, ...request({ features: 'width=500' }) }, desktopGesture)
    ).toBe(false)
    expect(
      waitsForPopupOpener({ ...video, ...request() }, { ...desktopGesture, fromThisDesktop: false })
    ).toBe(false)
    // Unobserved scripted opens still resolve the child opener before any tab conversion;
    // foreground-tab unobserved opens keep their existing immediate conversion.
    expect(waitsForPopupOpener({ ...video, ...request() }, null)).toBe(true)
    expect(
      waitsForPopupOpener({ ...video, ...request({ disposition: 'foreground-tab' }) }, null)
    ).toBe(false)
  })

  it('keeps OAuth and blank popups attached to their opener', () => {
    expect(isNewBrowserTabPopupIntent({ ...video, ...request() })).toBe(true)
    expect(isNewBrowserTabPopupIntent({ ...oauth, ...request() })).toBe(false)
    expect(isNewBrowserTabPopupIntent({ url: 'about:blank', ...request() })).toBe(false)
    // The null-opener child branch re-applies this exclusion (a noopener OAuth popup has no
    // opener by design, yet must stay a popup rather than become a tab).
    expect(isOAuthAuthorizationUrl(oauth.url)).toBe(true)
    expect(isOAuthAuthorizationUrl(video.url)).toBe(false)
    expect(isOAuthAuthorizationUrl('not a url')).toBe(false)
  })
})
