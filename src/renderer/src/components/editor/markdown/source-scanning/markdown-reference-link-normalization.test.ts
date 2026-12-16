import { expect, it } from 'vitest'
import { normalizeMarkdownReferenceLinks } from './markdown-reference-link-normalization'

it('inlines prose references without rewriting literal examples in code spans', () => {
  const markdown = 'See [docs], `[docs]` and `` `[docs]` ``.\n\n[docs]: https://example.test'
  expect(normalizeMarkdownReferenceLinks(markdown)).toBe(
    'See [docs](https://example.test), `[docs]` and `` `[docs]` ``.\n\n'
  )
})

it('keeps literal code in one cell while expanding prose in the next', () => {
  const markdown =
    '| Left | Right |\n| --- | --- |\n| `[docs]` <?value | [docs] ?> |\n\n[docs]: https://example.test'
  expect(normalizeMarkdownReferenceLinks(markdown)).toBe(
    '| Left | Right |\n| --- | --- |\n| `[docs]` <?value | [docs](https://example.test) ?> |\n\n'
  )
})
