import { describe, expect, it } from 'vitest'
import { toChromeWebRequestDetails } from './browser-extension-web-request-details'

describe('toChromeWebRequestDetails Kagi token redaction', () => {
  it('strips Kagi session tokens from url, redirectUrl, and Location response headers', () => {
    const details = toChromeWebRequestDetails(
      {
        id: 42,
        url: 'https://kagi.com/search?token=secret-token&q=orca',
        method: 'GET',
        resourceType: 'mainFrame',
        timestamp: 1_700_000_000_000,
        redirectURL: 'https://www.kagi.com/search?token=redirect-secret&q=orca',
        responseHeaders: {
          Location: ['https://kagi.com/search?token=header-secret&q=orca'],
          'Content-Type': ['text/html'],
          'Set-Cookie': ['session=hidden']
        }
      },
      { tabId: 10, windowId: 1 },
      { frameId: 0, parentFrameId: -1, frameType: 'outermost_frame', documentLifecycle: 'active' }
    )

    expect(details.url).toBe('https://kagi.com/search?q=orca')
    expect(details.redirectUrl).toBe('https://www.kagi.com/search?q=orca')
    expect(details.responseHeaders).toEqual([
      { name: 'Location', value: 'https://kagi.com/search?q=orca' },
      { name: 'Content-Type', value: 'text/html' }
    ])
  })
})
