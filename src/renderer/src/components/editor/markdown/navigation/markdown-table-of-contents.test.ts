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
  ['turns code span newlines into spaces', 'x `a\nb` y\n===', ['x-a-b-y']]
])('%s', (_behavior, markdown, expectedIds) => {
  expect(tocIds(buildMarkdownTableOfContents(markdown))).toEqual(expectedIds)
})

it('keeps TOML front matter comments out of the preview headings and slugs', () => {
  const markdown = '+++\n# Real heading\ntitle = "Hello"\n+++\n\n# Real heading\n\nBody text.\n'
  const { document } = parseMarkdownPreviewDocument(markdown)

  expect(document.blocks).toHaveLength(2)
  expect(tocIds(document.toc)).toEqual(['real-heading'])
  expect(tocIds(buildMarkdownTableOfContents(markdown))).toEqual(['real-heading'])
})

it('takes the id and title of an inline HTML heading from its rendered text', () => {
  const [item] = buildMarkdownTableOfContents('## Press <kbd>Ctrl</kbd>+<kbd>K</kbd>\n')

  expect({ id: item?.id, title: item?.title }).toEqual({ id: 'press-ctrlk', title: 'Press Ctrl+K' })
})
