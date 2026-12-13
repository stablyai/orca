import { describe, expect, it, vi } from 'vitest'
import type { BrowserLoadError } from '../../../../shared/browser/workspaces/browser-workspace-types'
import {
  readBrowserTabLiveRowFields,
  type BrowserTabLiveRowReads,
  type LiveGuest
} from './browser-tab-live-row-fields'

vi.mock('../../../../shared/workspace-layout/layout-owner-switch', () => ({
  ORCA_LAYOUT_OWNER_IS_MAIN: true
}))

function guest(fields: { url: string; title?: string; crashed?: boolean; loading?: boolean }) {
  const live: LiveGuest = {
    isDestroyed: () => false,
    isCrashed: () => fields.crashed === true,
    getURL: () => fields.url,
    getTitle: () => fields.title ?? '',
    isLoadingMainFrame: () => fields.loading === true,
    navigationHistory: { canGoBack: () => true, canGoForward: () => false }
  }
  return live
}

function reads(loadError: BrowserLoadError | null = null): BrowserTabLiveRowReads {
  return {
    getPageIdsOfTab: () => [],
    getBrowserPageLoadError: () => loadError,
    getBrowserPageRemoteTabFaviconUrl: () => 'https://example.com/icon.png',
    getBrowserPageCertificateFailure: () => null,
    getBrowserPageAudioRowFields: () => ({}),
    isBrowserTabAudioMuted: () => false
  }
}

const read = (live: LiveGuest, error: BrowserLoadError | null = null) =>
  readBrowserTabLiveRowFields(reads(error), () => live, 'tab-1', 'page-1')

describe('readBrowserTabLiveRowFields', () => {
  it('titles a blank page New Tab, as the window does', () => {
    expect(read(guest({ url: 'data:text/html,', title: 'data:text/html,' })).title).toBe('New Tab')
    expect(read(guest({ url: 'about:blank', title: 'about:blank' })).title).toBe('New Tab')
  })

  it('never names chrome-error:// while a failed page reloads', () => {
    const fields = read(guest({ url: 'chrome-error://chromewebdata/', loading: true }))
    expect(fields).not.toHaveProperty('url')
    expect(fields).not.toHaveProperty('title')
    expect(fields.loading).toBe(true)
  })

  it('names a failed page by its requested address and keeps its saved title', () => {
    const error = {
      code: -105,
      description: 'NAME_NOT_RESOLVED',
      validatedUrl: 'https://gone.test/'
    }
    const fields = read(guest({ url: 'chrome-error://chromewebdata/', title: 'x' }), error)
    expect(fields).toMatchObject({ url: 'https://gone.test/', loadError: error })
    expect(fields).not.toHaveProperty('title')
  })

  it('leaves a crashed page its saved row: no page fields, no icon, no cleared error', () => {
    const fields = read(guest({ url: 'https://example.com/', crashed: true }))
    expect(fields).toEqual({ certificateFailure: null })
  })
})
