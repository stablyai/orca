import { describe, expect, it } from 'vitest'
import {
  escapeMarkdownLinkDestination,
  escapeMarkdownTextLinkDestination
} from './adf-media-destination'

describe('markdown destination encoding with IPv6 literals', () => {
  it('keeps the brackets of an IPv6 literal host', () => {
    expect(escapeMarkdownTextLinkDestination('https://[2001:db8::1]/a')).toBe(
      'https://[2001:db8::1]/a'
    )
    expect(escapeMarkdownLinkDestination('https://[2001:db8::1]:8443/x')).toBe(
      'https://[2001:db8::1]:8443/x'
    )
  })

  it('still encodes hostile characters outside the IPv6 literal', () => {
    expect(escapeMarkdownTextLinkDestination('https://[2001:db8::1]/a(b)')).toBe(
      'https://[2001:db8::1]/a%28b%29'
    )
  })

  it('keeps encoding brackets that are not an IPv6 host', () => {
    expect(escapeMarkdownTextLinkDestination('https://example.com/[weird]')).toBe(
      'https://example.com/%5Bweird%5D'
    )
  })

  it('still round-trips plain https URLs unchanged', () => {
    expect(escapeMarkdownTextLinkDestination('https://example.com/a?b=c')).toBe(
      'https://example.com/a?b=c'
    )
  })
})
