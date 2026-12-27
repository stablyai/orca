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

  it('covers narrower path-wildcard origins under a broader trailing-wildcard path prefix', () => {
    expect(originPatternCovers('https://github.com/org/*', 'https://github.com/org/repo/*')).toBe(
      true
    )
    expect(originPatternCovers('https://github.com/org/*', 'https://github.com/org/*/issues')).toBe(
      true
    )
    expect(originPatternCovers('https://github.com/org*', 'https://github.com/org/*')).toBe(true)
    expect(originPatternCovers('https://github.com/org/*', 'https://github.com/org*')).toBe(false)
    expect(originPatternCovers('https://github.com/org/repo/*', 'https://github.com/org/*')).toBe(
      false
    )
    expect(
      originPatternCovers('https://github.com/org/*/issues', 'https://github.com/org/repo/*')
    ).toBe(false)

    const manifest = { optional_host_permissions: ['https://github.com/org/*'] }
    expect(
      planBrowserExtensionPermissionRequest(
        manifest,
        { grantedPermissions: [], grantedOrigins: [] },
        { origins: ['https://github.com/org/repo/*'] }
      )
    ).toEqual({
      kind: 'prompt',
      add: { permissions: [], origins: ['https://github.com/org/repo/*'] }
    })
    expect(
      containsBrowserExtensionPermissions(
        manifest,
        { grantedPermissions: [], grantedOrigins: ['https://github.com/org/*'] },
        { origins: ['https://github.com/org/repo/*'] }
      )
    ).toBe(true)
  })
})
