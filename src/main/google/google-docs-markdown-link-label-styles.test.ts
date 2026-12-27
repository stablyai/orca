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

it('styles bold and italic together without writing the inner markers', async () => {
  expect(
    await markdownToDocText('***Important:*** read **_this_** and **bold *italic* text**')
  ).toMatchObject({
    text: 'Important: read this and bold italic text',
    spans: [
      { start: 0, end: 10, bold: true },
      { start: 0, end: 10, italic: true },
      { start: 16, end: 20, bold: true },
      { start: 16, end: 20, italic: true },
      { start: 25, end: 41, bold: true },
      { start: 30, end: 36, italic: true }
    ]
  })
  expect(await markdownToDocText('*italic **bold** text* and ___both___')).toMatchObject({
    text: 'italic bold text and both',
    spans: [
      { start: 0, end: 16, italic: true },
      { start: 7, end: 11, bold: true },
      { start: 21, end: 25, bold: true },
      { start: 21, end: 25, italic: true }
    ]
  })
  // Bold that ends where italic starts stays two separate styles.
  expect(await markdownToDocText('**bold***italic*')).toMatchObject({
    text: 'bolditalic',
    spans: [
      { start: 0, end: 4, bold: true },
      { start: 4, end: 10, italic: true }
    ]
  })
  // A star in a code span never closes italic inside bold.
  expect(await markdownToDocText('**a *b `*` c* d**')).toMatchObject({
    text: 'a *b `*` c* d',
    spans: [{ start: 0, end: 13, bold: true }]
  })
})
