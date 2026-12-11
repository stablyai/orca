import { expect, it } from 'vitest'
import { clampGrabPayload } from './browser-grab-payload'

it('keeps a clipped page title from splitting a surrogate pair', () => {
  const payload = clampGrabPayload({
    page: { title: `${'a'.repeat(499)}\u{1F600}tail`, sanitizedUrl: 'https://example.com/' },
    target: { tagName: 'div' }
  })
  expect(payload?.page.title).toBe(`${'a'.repeat(499)} (truncated)`)
})
