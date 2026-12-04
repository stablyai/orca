import { expect, it } from 'vitest'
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
