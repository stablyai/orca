import { describe, expect, it } from 'vitest'
import {
  isBrowserTabPopupRequest,
  isNewBrowserTabPopupIntent,
  shouldAnswerPopupAsBrowserTab,
  waitsForPopupOpener
} from './browser-popup-new-tab-intent'

describe('isBrowserTabPopupRequest', () => {
  const namedFrame = 'listing_1683463716348987929'

  it('rejects named frames unless the caller has already proven there is no opener', () => {
    const request = {
      frameName: namedFrame,
      disposition: 'foreground-tab',
      features: ''
    }
    expect(isBrowserTabPopupRequest(request)).toBe(false)
    expect(isBrowserTabPopupRequest(request, { allowNamedFrame: true })).toBe(true)
  })

  it('accepts opener-less named links across tab dispositions and featureless new-window opens', () => {
    const rows = [
      { frameName: namedFrame, disposition: 'foreground-tab', features: '' },
      { frameName: namedFrame, disposition: 'foreground-tab', features: 'noopener,noreferrer' },
      { frameName: namedFrame, disposition: 'background-tab', features: '' },
      { frameName: namedFrame, disposition: 'new-window', features: '' },
      { frameName: namedFrame, disposition: 'new-window', features: 'noopener,noreferrer' }
    ]
    for (const row of rows) {
      expect(isBrowserTabPopupRequest(row, { allowNamedFrame: true }), JSON.stringify(row)).toBe(
        true
      )
    }
  })

  it('still rejects explicit popup features, non-tab dispositions, and POST bodies when named', () => {
    const rows = [
      {
        frameName: namedFrame,
        disposition: 'new-window',
        features: 'noopener,width=500,height=600'
      },
      { frameName: namedFrame, disposition: 'new-window', features: 'noopener,popup' },
      { frameName: namedFrame, disposition: 'default', features: '' },
      { frameName: namedFrame, disposition: 'other', features: '' },
      {
        frameName: namedFrame,
        disposition: 'foreground-tab',
        features: '',
        postBody: { contentType: 'application/x-www-form-urlencoded', data: [] }
      }
    ]
    for (const row of rows) {
      expect(isBrowserTabPopupRequest(row, { allowNamedFrame: true }), JSON.stringify(row)).toBe(
        false
      )
    }
  })
})

describe('isNewBrowserTabPopupIntent and waitsForPopupOpener', () => {
  const desktopGesture = { byAgent: false, fromThisDesktop: true, systemBrowserChord: false }

  it('never converts named frames, about:blank, or OAuth URLs into tabs up front', () => {
    const cases = [
      {
        url: 'https://www.airbnb.com/rooms/1',
        frameName: 'listing_123',
        disposition: 'foreground-tab'
      },
      { url: 'https://auth.example.com/login', frameName: 'oauth', disposition: 'foreground-tab' },
      { url: 'about:blank', frameName: '', disposition: 'foreground-tab' },
      {
        url: 'https://auth.example.com/authorize?client_id=abc&redirect_uri=https://app.example.com/cb&response_type=code',
        frameName: '',
        disposition: 'foreground-tab'
      }
    ]
    for (const request of cases) {
      expect(isNewBrowserTabPopupIntent(request), request.url).toBe(false)
      expect(waitsForPopupOpener(request, desktopGesture), request.url).toBe(false)
    }
  })

  it('excludes named OAuth URLs and paired-viewer desktop named opens while preserving base unnamed behavior', () => {
    const oauthUrl =
      'https://auth.example.com/authorize?client_id=abc&redirect_uri=https://app.example.com/cb&response_type=code'
    const listingUrl = 'https://www.airbnb.com/rooms/1'

    expect(
      isBrowserTabPopupRequest(
        { url: oauthUrl, frameName: 'oauth', disposition: 'foreground-tab', features: 'noopener' },
        { allowNamedFrame: true }
      )
    ).toBe(false)
    expect(
      isBrowserTabPopupRequest(
        { url: oauthUrl, frameName: '', disposition: 'foreground-tab', features: 'noopener' },
        { allowNamedFrame: true }
      )
    ).toBe(true)
    expect(
      isBrowserTabPopupRequest(
        {
          url: listingUrl,
          frameName: 'listing_1683463716348987929',
          disposition: 'foreground-tab'
        },
        { allowNamedFrame: true }
      )
    ).toBe(true)

    expect(
      shouldAnswerPopupAsBrowserTab(
        { url: listingUrl, frameName: 'listing_123', disposition: 'foreground-tab' },
        desktopGesture,
        null,
        { allowNamedOpenerlessTab: true }
      )
    ).toBe(true)
    expect(
      shouldAnswerPopupAsBrowserTab(
        { url: listingUrl, frameName: 'listing_123', disposition: 'foreground-tab' },
        desktopGesture,
        null,
        { allowNamedOpenerlessTab: false }
      )
    ).toBe(false)
    expect(
      shouldAnswerPopupAsBrowserTab(
        { url: listingUrl, frameName: '', disposition: 'foreground-tab' },
        desktopGesture,
        null,
        { allowNamedOpenerlessTab: false }
      )
    ).toBe(true)
    expect(
      shouldAnswerPopupAsBrowserTab(
        { url: oauthUrl, frameName: 'oauth', disposition: 'foreground-tab', features: 'noopener' },
        desktopGesture,
        null,
        { allowNamedOpenerlessTab: true }
      )
    ).toBe(false)
    expect(
      shouldAnswerPopupAsBrowserTab(
        { url: listingUrl, frameName: 'listing_123', disposition: 'foreground-tab' },
        desktopGesture,
        undefined,
        { allowNamedOpenerlessTab: true }
      )
    ).toBe(false)
  })
})
