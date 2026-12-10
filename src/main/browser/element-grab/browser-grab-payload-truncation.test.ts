import { expect, it } from 'vitest'
import { clampGrabPayload } from './browser-grab-payload'

// A cut between an emoji's surrogates would forward a lone high surrogate that renders as U+FFFD.
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/

it('keeps a clipped page title from splitting a surrogate pair', () => {
  const payload = clampGrabPayload({
    page: { title: `${'a'.repeat(499)}\u{1F600}tail`, sanitizedUrl: 'https://example.com/' },
    target: { tagName: 'div' }
  })
  expect(payload?.page.title).toBe(`${'a'.repeat(499)} (truncated)`)
})

it('keeps a clipped text snippet and html snippet whole at the emoji', () => {
  const payload = clampGrabPayload({
    page: { title: 'Example', sanitizedUrl: 'https://example.com/' },
    target: {
      tagName: 'div',
      textSnippet: `${'a'.repeat(199)}\u{1F600}tail`,
      htmlSnippet: `${'<p>'.repeat(1365)}\u{1F600}`
    }
  })
  expect(payload?.target.textSnippet).toBe(`${'a'.repeat(199)} (truncated)`)
  expect(payload?.target.textSnippet).not.toMatch(LONE_SURROGATE)
  expect(payload?.target.htmlSnippet).not.toMatch(LONE_SURROGATE)
})
