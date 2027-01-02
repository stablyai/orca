import { expect, it } from 'vitest'
import { createRichMarkdownEditorCodec } from '../../rich-markdown/document/rich-markdown-source-transport'
import { encodeRawMarkdownHtmlForRichEditor } from '../../rich-markdown/raw-source/raw-markdown-html'
import { normalizeMarkdownReferenceLinks } from './markdown-reference-link-normalization'

it('keeps reference-looking inline code literal while expanding adjacent prose references', () => {
  const source =
    '`[docs]` and ``[docs][manual] ` example`` and [docs]\n\n[docs]: https://example.com/docs\n[manual]: https://example.com/manual\n'
  expect(encodeRawMarkdownHtmlForRichEditor(source, createRichMarkdownEditorCodec())).toBe(
    '`[docs]` and ``[docs][manual] ` example`` and [docs](https://example.com/docs)\n\n'
  )
})

it('protects a route parameter only inside a matched link destination', () => {
  const source =
    'Open [Page](app/users/[id]/page.tsx). Use ](path "[id]") and [id].\n\n[id]: /guide/ids\n'
  expect(encodeRawMarkdownHtmlForRichEditor(source, createRichMarkdownEditorCodec())).toBe(
    'Open [Page](app/users/[id]/page.tsx). Use ](path "[id](/guide/ids)") and [id](/guide/ids).\n\n'
  )
})

it('does not pair the tail of an unmatched backtick run with a later code span', () => {
  const source = '`` a ` [docs] ` [docs]\n\n[docs]: https://example.com/docs\n'
  expect(encodeRawMarkdownHtmlForRichEditor(source, createRichMarkdownEditorCodec())).toBe(
    '`` a ` [docs] ` [docs](https://example.com/docs)\n\n'
  )
})

it.each([
  'A <!-- it`s --> See [docs] and `x` too.',
  '<img title="5` tall" src="a.png"> See [docs] and press ` now.',
  '[y](https://a.co/u`v) then [docs] and `x`.',
  '[y](https://a.co "it`s") then [docs] and `x`.',
  '[y](https://a.co/u_(v)`w) then [docs] and `x`.',
  '[y](https://a.co/u_(v(w))`x) then [docs] and `x`.',
  '[y](https://a.co (it`s)) then [docs] and `x`.',
  'call [cmd](`npm run`) then [docs] and `x`.',
  '<https://a.co/`x> then [docs] and `y`.'
])('expands references after a literal backtick in %s', (source) => {
  expect(normalizeMarkdownReferenceLinks(`${source}\n\n[docs]: https://e.co`)).toBe(
    `${source.replace('[docs]', '[docs](https://e.co)')}\n\n`
  )
})
