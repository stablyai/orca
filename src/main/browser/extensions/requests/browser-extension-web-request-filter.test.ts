import { describe, expect, it } from 'vitest'
import type { ChromeWebRequestDetails } from './browser-extension-web-request-details'
import { webRequestFilterMatches } from './browser-extension-web-request-filter'

const details: ChromeWebRequestDetails = {
  requestId: '1',
  url: 'https://example.com/app.js',
  method: 'GET',
  frameId: 0,
  parentFrameId: -1,
  tabId: 7,
  windowId: 3,
  type: 'script',
  timeStamp: 0
}

describe('webRequestFilterMatches', () => {
  it('reads a tabId or windowId of -1 as no filter, like Chrome', () => {
    expect(webRequestFilterMatches({ urls: ['<all_urls>'], tabId: -1 }, details)).toBe(true)
    expect(webRequestFilterMatches({ urls: ['<all_urls>'], windowId: -1 }, details)).toBe(true)
  })

  it('still filters by a real tabId or windowId', () => {
    expect(webRequestFilterMatches({ urls: ['<all_urls>'], tabId: 7, windowId: 3 }, details)).toBe(
      true
    )
    expect(webRequestFilterMatches({ urls: ['<all_urls>'], tabId: 8 }, details)).toBe(false)
    expect(webRequestFilterMatches({ urls: ['<all_urls>'], windowId: 4 }, details)).toBe(false)
  })
})
