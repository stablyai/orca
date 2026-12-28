import { describe, expect, it } from 'vitest'
import {
  containsBrowserExtensionPermissions,
  originPatternCovers,
  planBrowserExtensionPermissionRequest
} from './browser-extension-permission-grants'

describe('originPatternCovers', () => {
  it('compares the port apart from the host, as Chrome does', () => {
    expect(originPatternCovers('http://localhost:*/*', 'http://localhost:*/*')).toBe(true)
    expect(originPatternCovers('http://localhost/*', 'http://localhost:3000/*')).toBe(true)
    expect(originPatternCovers('*://*.example.com/*', 'https://app.example.com:8443/*')).toBe(true)
    expect(originPatternCovers('http://localhost:3000/*', 'http://localhost:*/*')).toBe(false)
    expect(originPatternCovers('http://localhost:3000/*', 'http://localhost:4000/*')).toBe(false)
    expect(originPatternCovers('*://localhost:3000/*', 'http://localhost:3000/*')).toBe(false)
    expect(originPatternCovers('*://localhost/*', '*://localhost:3000/*')).toBe(false)
  })

  it('rejects file:// and malformed patterns even when <all_urls> or file:///* is declared', () => {
    expect(originPatternCovers('<all_urls>', '<all_urls>')).toBe(true)
    expect(originPatternCovers('<all_urls>', 'https://example.com/*')).toBe(true)
    expect(originPatternCovers('<all_urls>', '*://*.example.com/*')).toBe(true)
    expect(originPatternCovers('<all_urls>', 'ftp://files.example.com/*')).toBe(true)

    for (const invalidOrDenied of [
      'file:///*',
      'file:///etc/*',
      'chrome://*/*',
      'chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/*',
      '*://localhost:3000/*',
      'https:///path',
      'not-a-pattern',
      ''
    ]) {
      expect(originPatternCovers('<all_urls>', invalidOrDenied), invalidOrDenied).toBe(false)
    }
    expect(originPatternCovers('file:///*', 'file:///*')).toBe(false)
  })
})

describe('file:// and invalid origin permission checks', () => {
  const emptyState = { grantedPermissions: [], grantedOrigins: [] }

  it('refuses requesting or reporting file:// and malformed origins under <all_urls>', () => {
    const manifest = { optional_host_permissions: ['<all_urls>'], host_permissions: ['file:///*'] }
    expect(
      containsBrowserExtensionPermissions(manifest, emptyState, { origins: ['file:///*'] })
    ).toBe(false)
    expect(
      planBrowserExtensionPermissionRequest(manifest, emptyState, { origins: ['file:///*'] })
    ).toEqual({
      kind: 'invalid',
      error: 'Only permissions specified in the manifest may be requested.'
    })
    expect(
      planBrowserExtensionPermissionRequest(manifest, emptyState, { origins: ['chrome://*/*'] })
    ).toEqual({
      kind: 'invalid',
      error: 'Only permissions specified in the manifest may be requested.'
    })
    expect(
      planBrowserExtensionPermissionRequest(manifest, emptyState, {
        origins: ['https://example.com/*']
      })
    ).toEqual({
      kind: 'prompt',
      add: { permissions: [], origins: ['https://example.com/*'] }
    })
  })
})
