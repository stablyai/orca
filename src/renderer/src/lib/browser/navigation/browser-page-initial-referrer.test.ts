import { afterEach, describe, expect, it } from 'vitest'
import {
  discardBrowserPageInitialReferrer,
  prepareBrowserPageInitialReferrer,
  queueBrowserPageInitialReferrer
} from './browser-page-initial-referrer'

afterEach(() => {
  for (const id of ['page-1', 'page-kagi', 'page-nav']) {
    discardBrowserPageInitialReferrer(id)
  }
})

describe('browser-page-initial-referrer renderer queue', () => {
  it('binds tokens to the initial URL, survives retries until consumed, and drops on URL change or explicit nav', () => {
    const url = 'https://shop.example/rooms/123'
    queueBrowserPageInitialReferrer('page-1', url, 'tok-1', 1_000)

    // Retry before consume still yields the same token
    expect(prepareBrowserPageInitialReferrer('page-1', url, 2_000)?.token).toBe('tok-1')
    const prepared = prepareBrowserPageInitialReferrer('page-1', url, 3_000)
    expect(prepared?.token).toBe('tok-1')
    prepared?.consume()
    expect(prepareBrowserPageInitialReferrer('page-1', url, 4_000)).toBeUndefined()

    // Kagi private-session URLs match their redacted model URL
    const kagiRaw = 'https://kagi.com/search?token=secret-1&q=cabin'
    const kagiModel = 'https://kagi.com/search?q=cabin'
    queueBrowserPageInitialReferrer('page-kagi', kagiRaw, 'tok-kagi', 1_000)
    expect(prepareBrowserPageInitialReferrer('page-kagi', kagiModel, 2_000)?.token).toBe('tok-kagi')

    // URL mismatch or explicit navigation (null) discards the token immediately
    queueBrowserPageInitialReferrer('page-nav', url, 'tok-nav', 1_000)
    expect(
      prepareBrowserPageInitialReferrer('page-nav', 'https://other.example/', 2_000)
    ).toBeUndefined()
    expect(prepareBrowserPageInitialReferrer('page-nav', url, 2_000)).toBeUndefined()

    queueBrowserPageInitialReferrer('page-nav', url, 'tok-nav-2', 1_000)
    expect(prepareBrowserPageInitialReferrer('page-nav', null, 2_000)).toBeUndefined()
    expect(prepareBrowserPageInitialReferrer('page-nav', url, 2_000)).toBeUndefined()
  })
})
