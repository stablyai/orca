import { expect, it } from 'vitest'
import { botItemCommentImages } from '#shared/bots/items/bot-items'
import { botItemInlineImages } from './bot-item-inline-images'

const event = {
  images: [
    { path: '/attachments/123.png', name: 'option-a.png', bytes: 42 },
    { path: 'C:\\attachments\\Option B #2 (50%).png', name: '', bytes: 42 },
    { path: '/attachments/456.png', name: 'reference.png', bytes: 42 }
  ],
  files: [{ path: '/attachments/report.pdf', name: 'report.pdf', bytes: 42 }]
}

it('resolves image names and host basenames, leaving only unused images in the strip', () => {
  const markdown = [
    '![Option A](option-a.png)',
    '',
    '| Design | Preview |',
    '| --- | --- |',
    '| B | ![Option B](<Option B #2 (50%25).png>) |',
    '',
    '- ![Option A again](option-a.png)',
    '- ![Report](report.pdf)'
  ].join('\n')
  const { resolve, remaining } = botItemInlineImages(markdown, botItemCommentImages(event))

  expect(
    ['option-a.png', 'Option%20B%20%232%20%2850%25%29.png', 'option-a.png'].map(resolve)
  ).toEqual([0, 1, 0])
  expect(resolve('report.pdf')).toBeUndefined()
  expect(remaining).toEqual([2])
})

it('ignores code, escaped syntax and paths even when their basenames match attached images', () => {
  const paths = [
    'file:///attachments/option-a.png',
    '/attachments/option-a.png',
    '../option-a.png',
    'other/option-a.png',
    'C:%5Cattachments%5Coption-a.png',
    '%2e%2e%2foption-a.png',
    'https://example.test/option-a.png',
    'missing.png'
  ]
  const markdown = [
    '`![Inline code](option-a.png)`',
    '',
    '```md',
    '![Fenced code](reference.png)',
    '```',
    '',
    '\\![Escaped](reference.png)',
    ...paths.map((path) => `![Blocked](${path})`),
    '',
    '![Allowed](<Option B #2 (50%25).png>)'
  ].join('\n')
  const { resolve, remaining } = botItemInlineImages(markdown, botItemCommentImages(event))

  expect([...paths, 'option-a.png', 'reference.png'].map(resolve)).toEqual(
    Array(10).fill(undefined)
  )
  expect(remaining).toEqual([0, 2])
})

it('resolves image references using the first definition and deduplicates repeated references', () => {
  const markdown = [
    '![A][Preview] ![Preview][] ![Preview] ![B][other]',
    '',
    '[preview]: option-a.png',
    '[PREVIEW]: reference.png',
    '[other]: Option%20B%20%232%20%2850%25%29.png',
    '[unused]: reference.png'
  ].join('\n')
  const { resolve, remaining } = botItemInlineImages(markdown, botItemCommentImages(event))

  expect(resolve('option-a.png')).toBe(0)
  expect(resolve('Option%20B%20%232%20%2850%25%29.png')).toBe(1)
  expect(resolve('reference.png')).toBeUndefined()
  expect(remaining).toEqual([2])
})

it.each([
  ['without a footnote reference', 'Text', [0, 1, 2]],
  ['with chained footnote references', 'Text[^first]', [2]]
] as const)('keeps the correct attachments in the strip %s', (_, body, remaining) => {
  const markdown = [
    body,
    '',
    '[^first]: Direct ![A](option-a.png) and another footnote[^second].',
    '',
    '[^second]: Reference ![B][preview] and a link back[^first].',
    '',
    '[preview]: Option%20B%20%232%20%2850%25%29.png'
  ].join('\n')

  expect(botItemInlineImages(markdown, botItemCommentImages(event)).remaining).toEqual(remaining)
})
