import { expect, it } from 'vitest'
import { appendRequests, markdownToDocText } from './google-docs-markdown'

it.each(['Check src/*.ts and lib/*.js', 'Budget: $100*2 and $200*3'])(
  'keeps the stars of file patterns and sums: %s',
  async (markdown) => {
    expect(await markdownToDocText(markdown)).toMatchObject({ text: markdown, spans: [] })
  }
)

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

it('writes inline code inside bold without saving the code delimiters', async () => {
  const requests = await appendRequests('😀 **Run `` orca`status `` now**', 5, true)

  expect(requests[0]).toEqual({
    insertText: { location: { index: 5 }, text: '\n😀 Run orca`status now' }
  })
  expect(requests).toContainEqual({
    updateTextStyle: {
      range: { startIndex: 9, endIndex: 28 },
      textStyle: { bold: true },
      fields: 'bold'
    }
  })
  expect(requests).toContainEqual({
    updateTextStyle: {
      range: { startIndex: 13, endIndex: 24 },
      textStyle: { weightedFontFamily: { fontFamily: 'Roboto Mono' } },
      fields: 'weightedFontFamily'
    }
  })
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

it('decodes Markdown ampersands in link destinations once, respecting backslash escapes', async () => {
  const markdown = String.raw`[report](https://example.test/?a=1&amp;b=2&#38;c=3&#x26;d=4\&amp;e&amp;amp;f%26g)`
  expect((await markdownToDocText(markdown)).spans).toEqual([
    { start: 0, end: 6, link: 'https://example.test/?a=1&b=2&c=3&d=4&amp;e&amp;f%26g' }
  ])
})

it('decodes character references once, outside code, and keeps later styles in place', async () => {
  expect(
    await markdownToDocText(
      'A &amp;lt; B &#42;x&#42; **C &lt; D** `&amp;` https://x.test?a&amp;b &#13;*end*'
    )
  ).toMatchObject({
    text: 'A &lt; B *x* C < D &amp; https://x.test?a&b  end',
    spans: [
      { start: 13, end: 18, bold: true },
      { start: 19, end: 24, code: true },
      { start: 45, end: 48, italic: true }
    ]
  })
  // Docs would read a leading tab as a list level.
  expect((await markdownToDocText('- &#9;x\n- &#x9;y')).text).toBe(' x\n y')
})
