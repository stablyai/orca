import { expect, it } from 'vitest'
import { parseMarkdownPreviewDocument } from '../../markdown-preview/document-worker/markdown-preview-document-tree'
import { buildMarkdownTableOfContents, type MarkdownTocItem } from './markdown-table-of-contents'

function tocIds(items: MarkdownTocItem[]): string[] {
  return items.flatMap((item) => [item.id, ...tocIds(item.children)])
}

it.each([
  [
    'keeps repeated spaces in the id',
    '## Build status\n\n## Build  status',
    ['build-status', 'build--status']
  ],
  ['counts h6 headings toward duplicate suffixes', '## A\n\n###### A\n\n## A', ['a', 'a-2']],
  ['turns code span newlines into spaces', 'x `a\nb` y\n===', ['x-a-b-y']],
  [
    'mirrors the rendered footnote reference number in the id',
    '## Setup[^note]\n\nFirst.\n\n## Setup\n\nSecond.\n\n[^note]: Reference text.',
    ['setup1', 'setup']
  ],
  [
    'numbers footnote references by first appearance across the document',
    'Intro[^a] and other[^b].\n\nRepeat[^a].\n\n## H[^b] and [^a]\n\nBody.\n\n[^a]: A.\n[^b]: B.',
    ['h2-and-1']
  ]
])('%s', (_behavior, markdown, expectedIds) => {
  expect(tocIds(buildMarkdownTableOfContents(markdown))).toEqual(expectedIds)
})

it('labels a footnote heading without the rendered reference number', () => {
  const [entry] = buildMarkdownTableOfContents('## Setup[^note]\n\nBody.\n\n[^note]: Text.')
  expect(entry?.title).toBe('Setup')
})

it('keeps TOML front matter comments out of the preview headings and slugs', () => {
  const markdown = '+++\n# Real heading\ntitle = "Hello"\n+++\n\n# Real heading\n\nBody text.\n'
  const { document } = parseMarkdownPreviewDocument(markdown)

  expect(document.blocks).toHaveLength(2)
  expect(tocIds(document.toc)).toEqual(['real-heading'])
  expect(tocIds(buildMarkdownTableOfContents(markdown))).toEqual(['real-heading'])
})
