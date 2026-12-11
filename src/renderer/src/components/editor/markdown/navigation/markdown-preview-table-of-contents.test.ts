import { expect, it } from 'vitest'
import { parseMarkdownPreviewDocument } from '../../markdown-preview/document-worker/markdown-preview-document-tree'
import { buildMarkdownPreviewTableOfContents } from './markdown-preview-table-of-contents'
import type { MarkdownTocItem } from './markdown-table-of-contents'

function tocIds(items: MarkdownTocItem[]): string[] {
  return items.flatMap((item) => [item.id, ...tocIds(item.children)])
}

function titles(items: MarkdownTocItem[]): string[] {
  return items.flatMap((item) => [item.title, ...titles(item.children)])
}

it.each([
  [
    'a heading footnote reference',
    '## Setup[^note]\n\nFirst section.\n\n## Setup\n\nSecond section.\n\n[^note]: Note.\n',
    ['setup1', 'setup']
  ],
  [
    'footnotes numbered from earlier body references',
    'Note[^a]\n\n## Setup[^b]\n\n## Setup\n\n[^a]: A.\n[^b]: B.\n',
    ['setup2', 'setup']
  ],
  [
    'footnote syntax inside math',
    '$x[^a]$\n\n## Setup[^b]\n\n## Setup2\n\n[^a]: A\n[^b]: B\n',
    ['setup1', 'setup2']
  ],
  [
    'table cells past the header width',
    '| a |\n| - |\n| b | c[^a] |\n\n## Setup[^b]\n\n## Setup2\n\n[^a]: A\n[^b]: B\n',
    ['setup1', 'setup2']
  ],
  [
    'headings inside footnotes',
    'Use[^a]\n\n[^a]:\n    ## Setup[^b]\n\n## Setup2\n\n## Setup2-1\n\n[^b]: B',
    ['setup2', 'setup2-1', 'setup2-2']
  ],
  ['image alt text', '## Logo ![brand](a.png) here\n', ['logo--here']],
  ['inline HTML', '## A <em>B</em> <!-- note -->\n', ['a-b-']],
  ['an empty slug', '## ???\n\n## Next\n', ['', 'next']],
  [
    'an unclosed table tag pulling later headings into one',
    '## The <table> element\n\ntext\n\n## Next\n\n### Sub\n\n## Another\n',
    ['the--elementtextnextsubanother', 'next', 'sub', 'another']
  ]
])('outline ids match the rendered heading ids: %s', (_case, markdown, expectedIds) => {
  const renderedIds = tocIds(parseMarkdownPreviewDocument(markdown).document.toc).filter(
    (id) => id !== 'user-content-footnote-label'
  )

  expect(renderedIds).toEqual(expectedIds)
  expect(tocIds(buildMarkdownPreviewTableOfContents(markdown))).toEqual(expectedIds)
})

it('lets a raw HTML heading take its slug first without an outline entry', () => {
  const markdown = '<h2>Setup</h2>\n\n## Setup\n'

  expect(tocIds(parseMarkdownPreviewDocument(markdown).document.toc)).toEqual(['setup', 'setup-1'])
  expect(tocIds(buildMarkdownPreviewTableOfContents(markdown))).toEqual(['setup-1'])
})

it('titles read as written, without footnote numbers or rendered math', () => {
  const markdown =
    '## Setup[^note]\n\n## Energy $E = mc^2$\n\n## A <em>B</em>\n\n## Line<br>break\n\n[^note]: Note.\n'

  expect(titles(buildMarkdownPreviewTableOfContents(markdown))).toEqual([
    'Setup',
    'Energy $E = mc^2$',
    'A B',
    'Line break'
  ])
})

it('ends a title where raw HTML pulled later blocks into the heading', () => {
  const markdown =
    '## Using <ul> lists\n\n## The <table> element\n\ntext\n\n## Next\n\n### Sub\n\n## Another\n'

  expect(titles(buildMarkdownPreviewTableOfContents(markdown))).toEqual([
    'Using lists',
    'The element',
    'Next',
    'Sub',
    'Another'
  ])
  expect(
    titles(buildMarkdownPreviewTableOfContents('Body[^1]\n\n## A <table>\n\n[^1]: The note.\n'))
  ).toEqual(['A'])
})
