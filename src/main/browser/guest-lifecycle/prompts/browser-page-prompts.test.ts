import { describe, expect, it } from 'vitest'
import { BROWSER_SITE_PERMISSION_LOCAL_FILES_ORIGIN } from '../../../../shared/browser/site-settings/browser-site-permission'
import { browserSitePermissionOrigin } from './browser-page-prompts'

describe('browserSitePermissionOrigin', () => {
  it.each([
    { url: 'file:///Users/me/doc.html', expected: BROWSER_SITE_PERMISSION_LOCAL_FILES_ORIGIN },
    { url: 'FILE:///Users/me/doc.html', expected: BROWSER_SITE_PERMISSION_LOCAL_FILES_ORIGIN },
    { url: '  File:///Users/me/doc.html', expected: BROWSER_SITE_PERMISSION_LOCAL_FILES_ORIGIN },
    { url: 'https://example.com/page', expected: 'https://example.com' },
    { url: 'data:text/html,hi', expected: null },
    { url: null, expected: null }
  ])('returns $expected for $url', ({ url, expected }) => {
    expect(browserSitePermissionOrigin(url)).toBe(expected)
  })
})
