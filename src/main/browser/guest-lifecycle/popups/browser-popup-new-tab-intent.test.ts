import { describe, expect, it } from 'vitest'
import {
  shouldAnswerPopupAsBrowserTab,
  type NewBrowserTabPopupRequest
} from './browser-popup-new-tab-intent'

const desktopGesture = { byAgent: false, fromThisDesktop: true, systemBrowserChord: false }
const listing = {
  url: 'https://www.airbnb.com/rooms/1',
  frameName: 'listing_123',
  disposition: 'foreground-tab'
}
const oauth = {
  url: 'https://auth.example.com/authorize?client_id=abc&redirect_uri=https://app.example.com/cb&response_type=code',
  frameName: 'oauth',
  disposition: 'foreground-tab'
}

describe('shouldAnswerPopupAsBrowserTab for named frames', () => {
  it('opens a tab only for a proven opener-less, allowed, non-OAuth named open', () => {
    const answer = (
      request: NewBrowserTabPopupRequest,
      childOpener: Electron.WebFrameMain | null | undefined,
      allowNamedOpenerlessTab: boolean
    ): boolean =>
      shouldAnswerPopupAsBrowserTab(request, desktopGesture, childOpener, {
        allowNamedOpenerlessTab
      })

    expect(answer(listing, null, true)).toBe(true)
    expect(answer(listing, undefined, true)).toBe(false)
    expect(answer(listing, null, false)).toBe(false)
    expect(answer(oauth, null, true)).toBe(false)
    expect(answer({ ...listing, disposition: 'new-window', features: 'popup' }, null, true)).toBe(
      false
    )
  })
})
