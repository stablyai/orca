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
    'slugs a footnote reference as the number the preview renders',
    '## Setup[^note]\n\nFirst.\n\n## Setup\n\nSecond.\n\n[^note]: Reference text.',
    ['setup1', 'setup']
  ],
  [
    'numbers footnotes in order of first use across the document',
    'Intro[^b].\n\n## Setup[^a]\n\n## Setup\n\n[^a]: A.\n[^b]: B.',
    ['setup2', 'setup']
  ]
])('%s', (_behavior, markdown, expectedIds) => {
  expect(tocIds(buildMarkdownTableOfContents(markdown))).toEqual(expectedIds)
})

it('keeps the footnote number out of the visible title', () => {
  const [item] = buildMarkdownTableOfContents('## Setup[^note]\n\n[^note]: Reference text.')
  expect([item.id, item.title]).toEqual(['setup1', 'Setup'])
})
it('keeps TOML front matter comments out of the preview headings and slugs', () => {
  const markdown = '+++\n# Real heading\ntitle = "Hello"\n+++\n\n# Real heading\n\nBody text.\n'
  const { document } = parseMarkdownPreviewDocument(markdown)

  expect(document.blocks).toHaveLength(2)
  expect(tocIds(document.toc)).toEqual(['real-heading'])
  expect(tocIds(buildMarkdownTableOfContents(markdown))).toEqual(['real-heading'])
})
