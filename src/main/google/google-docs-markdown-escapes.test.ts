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

it('decodes escaped punctuation throughout a link destination, including its scheme', () => {
  for (const destination of [
    String.raw`https\://example.test/a`,
    String.raw`https:\/\/example.test/a`,
    String.raw`https\:\/\/example.test/a`
  ]) {
    expect(appendRequests(`[x](${destination})`, 1, false)).toEqual(
      expect.arrayContaining([
        { insertText: { location: { index: 1 }, text: 'x' } },
        {
          updateTextStyle: {
            range: { startIndex: 1, endIndex: 2 },
            textStyle: { link: { url: 'https://example.test/a' } },
            fields: 'link'
          }
        }
      ])
    )
  }
})

it('keeps code-span backslashes when code appears inside another inline mark', () => {
  const markdown = '**`a\\*b` \\*plain\\*** _``c\\_d`` \\_plain\\__'
  const requests = appendRequests(markdown, 1, false)
  expect(requests[0]).toEqual({
    insertText: {
      location: { index: 1 },
      text: '`a\\*b` *plain* ``c\\_d`` _plain_'
    }
  })
  // Escaped backticks are text; a longer code delimiter can contain a shorter backtick run.
  expect(appendRequests('**\\`text\\` \\*outside\\***', 1, false)[0]).toEqual({
    insertText: { location: { index: 1 }, text: '`text` *outside*' }
  })
  expect(appendRequests('**``a`\\*b``**', 1, false)[0]).toEqual({
    insertText: { location: { index: 1 }, text: '``a`\\*b``' }
  })
})
