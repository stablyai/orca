import { expect, it } from 'vitest'
import { normalizeMarkdownReferenceLinks } from './markdown-reference-link-normalization'

it('inlines prose references without rewriting literal examples in code spans', () => {
  const markdown = 'See [docs], `[docs]` and `` `[docs]` ``.\n\n[docs]: https://example.test'
  expect(normalizeMarkdownReferenceLinks(markdown)).toBe(
    'See [docs](https://example.test), `[docs]` and `` `[docs]` ``.\n\n'
  )
})
