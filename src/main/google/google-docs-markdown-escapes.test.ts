import { expect, it } from 'vitest'
import { appendRequests, markdownToDocText } from './google-docs-markdown'

it('preserves escaped punctuation and keeps Docs style ranges on the decoded text', async () => {
  const markdown = [
    String.raw`😀 \*literal\* **a\**b** _x\_y_ [a\]b](https://example.test/a\(b\)) `,
    '`\\*code\\*` ',
    String.raw`\\*yes* | C:\temp`
  ].join('')
  const requests = await appendRequests(markdown, 5, true)

  expect(requests).toEqual(
    expect.arrayContaining([
      {
        insertText: {
          location: { index: 5 },
          text: '\n😀 *literal* a**b x_y a]b \\*code\\* \\yes | C:\\temp'
        }
      },
      {
        updateTextStyle: {
          range: { startIndex: 19, endIndex: 23 },
          textStyle: { bold: true },
          fields: 'bold'
        }
      },
      {
        updateTextStyle: {
          range: { startIndex: 24, endIndex: 27 },
          textStyle: { italic: true },
          fields: 'italic'
        }
      },
      {
        updateTextStyle: {
          range: { startIndex: 28, endIndex: 31 },
          textStyle: { link: { url: 'https://example.test/a(b)' } },
          fields: 'link'
        }
      },
      {
        updateTextStyle: {
          range: { startIndex: 32, endIndex: 40 },
          textStyle: { weightedFontFamily: { fontFamily: 'Roboto Mono' } },
          fields: 'weightedFontFamily'
        }
      },
      {
        updateTextStyle: {
          range: { startIndex: 42, endIndex: 45 },
          textStyle: { italic: true },
          fields: 'italic'
        }
      }
    ])
  )

  const invalid = String.raw`[a](https://example.test/a\ b)`
  const plain = await appendRequests(invalid, 1, false)
  expect(plain[0]).toEqual({ insertText: { location: { index: 1 }, text: invalid } })
  expect(plain).toHaveLength(4)
})

it('links only the innermost label when an unescaped bracket opens before it', async () => {
  expect(await markdownToDocText('[a [b](https://example.test)')).toEqual({
    text: '[a b',
    paragraphs: [{ start: 0, end: 4 }],
    spans: [{ start: 3, end: 4, link: 'https://example.test' }]
  })
})

it('keeps code-span backslashes when code appears inside bold', async () => {
  expect((await appendRequests('**`a\\*b` \\*plain\\***', 1, false))[0]).toEqual({
    insertText: { location: { index: 1 }, text: '`a\\*b` *plain*' }
  })
})

it('keeps backslashes in a double-backtick code span that holds a backtick', async () => {
  const requests = await appendRequests('``a`\\*b``', 1, false)
  expect(requests[0]).toEqual({ insertText: { location: { index: 1 }, text: 'a`\\*b' } })
  expect(requests).toContainEqual({
    updateTextStyle: {
      range: { startIndex: 1, endIndex: 6 },
      textStyle: { weightedFontFamily: { fontFamily: 'Roboto Mono' } },
      fields: 'weightedFontFamily'
    }
  })
})

it('opens a code span after an escaped first backtick of a longer run', async () => {
  const requests = await appendRequests('\\``code`', 1, false)
  expect(requests[0]).toEqual({ insertText: { location: { index: 1 }, text: '`code' } })
  expect(requests).toContainEqual({
    updateTextStyle: {
      range: { startIndex: 2, endIndex: 6 },
      textStyle: { weightedFontFamily: { fontFamily: 'Roboto Mono' } },
      fields: 'weightedFontFamily'
    }
  })
})

it('links destinations whose scheme punctuation is escaped', async () => {
  for (const markdown of [
    String.raw`[x](https\://example.test/a)`,
    String.raw`[x](https:\/\/example.test/a)`,
    String.raw`[x](https\:\/\/example.test/a)`,
    String.raw`[x](https\:\/\/example.test/a "Preview")`
  ]) {
    expect(await markdownToDocText(markdown)).toEqual({
      text: 'x',
      paragraphs: [{ start: 0, end: 1 }],
      spans: [{ start: 0, end: 1, link: 'https://example.test/a' }]
    })
  }
})

it('preserves inner formatting on unclosed escaped-paren links without blocking later links', async () => {
  expect(
    await markdownToDocText(
      String.raw`[**a**](https://x/\)[b](https://y/\) [c](https://z/p(q) "t") [d](https://z/p(q) tail)`
    )
  ).toEqual({
    text: '[a](https://x/)[b](https://y/) c d tail)',
    paragraphs: [{ start: 0, end: 40 }],
    spans: [
      { start: 1, end: 2, bold: true },
      { start: 31, end: 32, link: 'https://z/p(q)' },
      { start: 33, end: 34, link: 'https://z/p(q' }
    ]
  })
})
