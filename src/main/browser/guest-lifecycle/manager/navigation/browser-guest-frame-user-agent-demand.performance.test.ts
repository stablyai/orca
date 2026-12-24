import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({ frame: {} }))
vi.mock('electron', () => ({
  app: {
    isReady: () => false,
    userAgentFallback:
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Orca/1.0.0 Chrome/140.0.0.0 Electron/38.0.0 Safari/537.36'
  },
  webContents: { fromId: () => undefined },
  webFrameMain: { fromId: () => state.frame }
}))

import { initializeBrowserProcessUserAgent } from '../../../identity/browser-process-user-agent'
import {
  clearBrowserGuestUserAgentDemand,
  hasBrowserSessionUserAgentDemand
} from '../../../identity/requests/browser-session-ua-demand'
import {
  noteBrowserGuestSubframeNavigation,
  settleBrowserGuestSubframe
} from './browser-guest-frame-user-agent-demand'

const session = {}
const fixture = { id: 41, session, isDestroyed: () => false }
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: demand tracking reads only id, session and isDestroyed.
const guest = fixture as unknown as Electron.WebContents

function siteFrame(url: string): Electron.WebFrameMain {
  const frame = {
    frameTreeNodeId: 7,
    url,
    origin: new URL(url).origin,
    detached: false,
    isDestroyed: () => false
  }
  state.frame = frame
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: demand tracking reads only these frame fields.
  return frame as unknown as Electron.WebFrameMain
}

// PR #56410: a top-level-only site's iframe must not turn on the profile-wide request listener.
describe('site iframe header-rewrite demand under Native', () => {
  beforeAll(() => {
    initializeBrowserProcessUserAgent('native')
  })

  afterEach(() => {
    clearBrowserGuestUserAgentDemand(guest.id)
  })

  it('adds no request listener for a Coupang ad iframe', () => {
    const url = 'https://ads-partners.coupang.com/widgets.html'
    noteBrowserGuestSubframeNavigation(guest, url, siteFrame(url))
    expect(hasBrowserSessionUserAgentDemand(guest.session)).toBe(false)
    settleBrowserGuestSubframe(guest, 1, 2)
    expect(hasBrowserSessionUserAgentDemand(guest.session)).toBe(false)
  })

  it('keeps the request listener for a Chase iframe', () => {
    const url = 'https://secure.chase.com/web/auth/'
    noteBrowserGuestSubframeNavigation(guest, url, siteFrame(url))
    expect(hasBrowserSessionUserAgentDemand(guest.session)).toBe(true)
    clearBrowserGuestUserAgentDemand(guest.id)
    settleBrowserGuestSubframe(guest, 1, 2)
    expect(hasBrowserSessionUserAgentDemand(guest.session)).toBe(true)
  })
})
