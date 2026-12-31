import { expect, it } from 'vitest'
import { toChromeWebRequestDetails } from './browser-extension-web-request-details'

it('never hands an extension the Kagi session token of a redirected request', () => {
  const details = toChromeWebRequestDetails(
    {
      id: 42,
      url: 'https://kagi.com/search?token=secret&q=orca',
      method: 'GET',
      resourceType: 'mainFrame',
      timestamp: 1_700_000_000_000,
      redirectURL: 'https://www.kagi.com/search?token=secret&q=orca',
      responseHeaders: {
        Location: ['https://kagi.com/search?token=secret&q=orca', '/search?token=secret&q=orca'],
        location: ['/login?next=1']
      }
    },
    { tabId: 10, windowId: 1 },
    { frameId: 0, parentFrameId: -1 }
  )

  expect(details.url).toBe('https://kagi.com/search?q=orca')
  expect(details.redirectUrl).toBe('https://www.kagi.com/search?q=orca')
  expect(details.responseHeaders).toEqual([
    { name: 'Location', value: 'https://kagi.com/search?q=orca' },
    { name: 'Location', value: 'https://kagi.com/search?q=orca' },
    { name: 'location', value: '/login?next=1' }
  ])
})
