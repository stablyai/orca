import { expect, it } from 'vitest'
import { parseMarkdownPreviewDocument } from '../../markdown-preview/document-worker/markdown-preview-document-tree'
import { buildMarkdownPreviewTableOfContents } from './markdown-preview-table-of-contents'
import { buildMarkdownTableOfContents, type MarkdownTocItem } from './markdown-table-of-contents'

function tocIds(items: MarkdownTocItem[]): string[] {
  return items.flatMap((item) => [item.id, ...tocIds(item.children)])
}

it.each([
  [
    'a heading footnote reference keeps it apart from a later same-title heading',
    '## Setup[^note]\n\nFirst section.\n\n## Setup\n\nSecond section.\n\n[^note]: Note.\n',
    ['setup1', 'setup']
  ],
  [
    'footnotes are numbered from earlier body references',
    'Note[^a]\n\n## Setup[^b]\n\n## Setup\n\n[^a]: A.\n[^b]: B.\n',
    ['setup2', 'setup']
  ],
  [
    'footer references number from the first of repeated definitions',
    'Text[^a]\n\n[^a]: First[^b]\n[^a]: Second[^c]\n\n[^b]: B\n\n    ## Note[^c]\n\n[^c]: C.\n',
    ['note3']
  ],
  [
    'footnote syntax inside inline math is not a reference',
    '$x[^a]$\n\n## Setup[^b]\n\n## Setup2\n\n[^a]: A\n[^b]: B\n',
    ['setup1', 'setup2']
  ],
  [
    'footnote syntax inside display math is not a reference',
    '$$\nx[^a]\n$$\n\n## Setup[^b]\n\n## Setup2\n\n[^a]: A\n[^b]: B\n',
    ['setup1', 'setup2']
  ],
  [
    'references in table cells past the header width are not rendered',
    '| a |\n| - |\n| b | c[^a] |\n\n## Setup[^b]\n\n## Setup2\n\n[^a]: A\n[^b]: B\n',
    ['setup1', 'setup2']
  ],
  [
    'footnote headings are slugged after the body, in footnote order',
    'Use[^a]\n\n[^a]:\n    ## Setup[^b]\n\n## Setup2\n\n## Setup2-1\n\n[^b]: B',
    ['setup2', 'setup2-1', 'setup2-2']
  ],
  [
    'unreferenced footnotes render no headings',
    'Body\n\n## Setup\n\n[^a]:\n    ## Setup\n',
    ['setup']
  ],
  ['heading math is slugged from its value', '## Title $$x$$ and $y$\n', ['title-x-and-y']],
  ['math inside a blockquote drops the quote markers', '> A $x\n> y$\n> ===\n', ['a-xy']],
  ['image alt text is not in the id', '## Logo ![brand](a.png) here\n', ['logo--here']],
  ['headings after an unclosed display math block', '$$\n\n## Hidden\n', []],
  ['inline HTML is slugged from its rendered text', '## A <em>B</em>\n', ['a-b']]
])('matches the rendered heading ids: %s', (_behavior, markdown, expectedIds) => {
  // The footnote footer's own label heading is not in the source outline.
  const renderedIds = tocIds(parseMarkdownPreviewDocument(markdown).document.toc).filter(
    (id) => id !== 'user-content-footnote-label'
  )

  expect(renderedIds).toEqual(expectedIds)
  expect(tocIds(buildMarkdownPreviewTableOfContents(markdown))).toEqual(expectedIds)
})

it('lets a raw HTML heading take its slug first, as the rich outline lists no raw headings', () => {
  const markdown = '<h2>Setup</h2>\n\n## Setup\n\n## Setup[^n]\n\n[^n]: N\n'

  expect(tocIds(parseMarkdownPreviewDocument(markdown).document.toc)).toEqual([
    'setup',
    'setup-1',
    'setup1',
    'user-content-footnote-label'
  ])
  expect(tocIds(buildMarkdownPreviewTableOfContents(markdown))).toEqual(['setup-1', 'setup1'])
})

it('leaves out an image-only heading, which renders an empty id', () => {
  expect(buildMarkdownPreviewTableOfContents('## ![logo](a.png)\n\n## Next\n')).toEqual([
    { children: [], id: 'next', level: 2, title: 'Next' }
  ])
})

it('keeps the rich outline titles: math as typed, no footnote numbers', () => {
  const markdown = '## Title $$x$$\n\n## Setup[^note] ![brand](a.png)\n\n[^note]: Note.\n'

  expect(buildMarkdownPreviewTableOfContents(markdown).map(({ title }) => title)).toEqual(
    buildMarkdownTableOfContents(markdown).map(({ title }) => title)
  )
})

it('shows a character reference inside math decoded, as the rich outline does', () => {
  const markdown = '## $a &amp; b$\n\n## Next\n'

  expect(buildMarkdownPreviewTableOfContents(markdown).map(({ title }) => title)).toEqual(
    buildMarkdownTableOfContents(markdown).map(({ title }) => title)
  )
  expect(buildMarkdownPreviewTableOfContents(markdown)[0]?.title).toBe('$a & b$')
})
