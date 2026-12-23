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
})
