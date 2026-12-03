import { expect, it } from 'vitest'
import { appendRequests } from './google-docs-markdown'

it('preserves escaped punctuation and keeps Docs style ranges on the decoded text', () => {
  const markdown = [
    String.raw`😀 \*literal\* **a\**b** _x\_y_ [a\]b](https://example.test/a\(b\)) `,
    '`\\*code\\*` ',
    String.raw`\\*yes* | C:\temp`
  ].join('')
  const requests = appendRequests(markdown, 5, true)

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
  const plain = appendRequests(invalid, 1, false)
  expect(plain[0]).toEqual({ insertText: { location: { index: 1 }, text: invalid } })
  expect(plain).toHaveLength(4)
})
