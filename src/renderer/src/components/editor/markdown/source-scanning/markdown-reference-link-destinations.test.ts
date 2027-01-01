import { expect, it } from 'vitest'
import { normalizeMarkdownReferenceLinks } from './markdown-reference-link-normalization'

it('does not expand a reference label inside a link destination', () => {
  const source = 'Open [Page](app/users/[id]/page.tsx) and [id] for details.\n\n[id]: /guide/ids'
  expect(normalizeMarkdownReferenceLinks(source)).toBe(
    'Open [Page](app/users/[id]/page.tsx) and [id](/guide/ids) for details.\n\n'
  )
})

it('does not expand a reference label inside an image destination or a link title', () => {
  const source = '![logo](img/[id].png) and [Page](a.md "see [id]") and [id]\n\n[id]: /guide/ids'
  expect(normalizeMarkdownReferenceLinks(source)).toBe(
    '![logo](img/[id].png) and [Page](a.md "see [id]") and [id](/guide/ids)\n\n'
  )
})

it('expands references after a stray ]( with no link opener', () => {
  const source = 'Text ](path/[id]) and [id]\n\n[id]: /guide/ids'
  expect(normalizeMarkdownReferenceLinks(source)).toBe(
    'Text ](path/[id](/guide/ids)) and [id](/guide/ids)\n\n'
  )
})

it('expands references after a link whose opener is escaped', () => {
  const source = '\\[Page](path/[id]) and [id]\n\n[id]: /guide/ids'
  expect(normalizeMarkdownReferenceLinks(source)).toBe(
    '\\[Page](path/[id](/guide/ids)) and [id](/guide/ids)\n\n'
  )
})

it('does not pair a stray [ from an earlier paragraph with a later ](', () => {
  const source = '[draft\n\nText ](path/[id]) and [id]\n\n[id]: /guide/ids'
  expect(normalizeMarkdownReferenceLinks(source)).toBe(
    '[draft\n\nText ](path/[id](/guide/ids)) and [id](/guide/ids)\n\n'
  )
})

it('still expands references after a link whose target does not close', () => {
  const source = '[Page](app/users and [id]\n\n[id]: /guide/ids'
  expect(normalizeMarkdownReferenceLinks(source)).toBe('[Page](app/users and [id](/guide/ids)\n\n')
})
