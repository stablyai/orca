import { describe, expect, it } from 'vitest'
import { originPatternCovers } from './browser-extension-permission-grants'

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

  it('never reports file access or an invalid pattern as granted by <all_urls>', () => {
    expect(originPatternCovers('<all_urls>', '<all_urls>')).toBe(true)
    expect(originPatternCovers('<all_urls>', 'https://example.com/*')).toBe(true)
    expect(originPatternCovers('<all_urls>', 'file:///*')).toBe(false)
    expect(originPatternCovers('file:///*', 'file:///*')).toBe(false)
    expect(originPatternCovers('<all_urls>', 'chrome://*/*')).toBe(false)
    expect(originPatternCovers('<all_urls>', 'not-a-pattern')).toBe(false)
  })
})
