import { expect, it } from 'vitest'
import { markdownToDocText } from './google-docs-markdown'

it('styles bold, italic and code inside a link label without writing their markers', async () => {
  expect(
    await markdownToDocText('😀 [**Docs** _and_ `code`](https://example.com) **next**')
  ).toEqual({
    text: '😀 Docs and code next',
    paragraphs: [{ start: 0, end: 21 }],
    spans: [
      { start: 3, end: 7, bold: true },
      { start: 8, end: 11, italic: true },
      { start: 12, end: 16, code: true },
      { start: 3, end: 16, link: 'https://example.com' },
      { start: 17, end: 21, bold: true }
    ]
  })
  // Escapes in the label decode; backslashes in its code span stay.
  expect((await markdownToDocText('[\\*a\\* `b\\*`](https://example.test)')).text).toBe('*a* b\\*')
})

it('writes an image as a link on its alt text, and a linked image as its outer link', async () => {
  expect(
    await markdownToDocText(
      "[![CI](https://example.com/ci_(1).svg 'CI')](https://example.com/runs) ![Chart](https://example.com/q3.png)"
    )
  ).toMatchObject({
    text: 'CI Chart',
    spans: [
      { start: 0, end: 2, link: 'https://example.com/runs' },
      { start: 3, end: 8, link: 'https://example.com/q3.png' }
    ]
  })
  expect((await markdownToDocText('Wow\\![Docs](https://example.com)')).text).toBe('Wow!Docs')
})

it('preserves quoted file patterns and style offsets in a linked image label', async () => {
  expect(
    await markdownToDocText(
      '🛠 [![*Run rg --glob "**/__tests__/*.ts" --glob "**/src/*.tsx"*](ci.svg)](https://example.com/run) **next**'
    )
  ).toMatchObject({
    text: '🛠 Run rg --glob "**/__tests__/*.ts" --glob "**/src/*.tsx" next',
    spans: [
      { start: 3, end: 58, italic: true },
      { start: 3, end: 58, link: 'https://example.com/run' },
      { start: 59, end: 63, bold: true }
    ]
  })
})
