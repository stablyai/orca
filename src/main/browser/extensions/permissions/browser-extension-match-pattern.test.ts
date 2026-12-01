import { describe, expect, it } from 'vitest'
import { matchesExtensionMatchPattern } from './browser-extension-match-pattern'

describe('matchesExtensionMatchPattern file-scheme denial', () => {
  it('never matches file:// URLs even for <all_urls> or file://* patterns', () => {
    expect(matchesExtensionMatchPattern('<all_urls>', 'file:///etc/hosts')).toBe(false)
    expect(matchesExtensionMatchPattern('file:///*', 'file:///etc/hosts')).toBe(false)
    expect(matchesExtensionMatchPattern('<all_urls>', 'https://example.com/app')).toBe(true)
  })
})
