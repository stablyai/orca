import { expect, it } from 'vitest'
import { appendRequests } from './google-docs-markdown'

it('writes formatted link labels without Markdown markers and keeps later UTF-16 ranges', () => {
  const requests = appendRequests(
    '😀 [**Docs** _and_ `code`](https://example.com) **next**',
    5,
    true
  )

  expect(requests[0]).toEqual({
    insertText: { location: { index: 5 }, text: '\n😀 Docs and code next' }
  })
  expect(requests.slice(4)).toEqual([
    {
      updateTextStyle: {
        range: { startIndex: 9, endIndex: 13 },
        textStyle: { bold: true },
        fields: 'bold'
      }
    },
    {
      updateTextStyle: {
        range: { startIndex: 14, endIndex: 17 },
        textStyle: { italic: true },
        fields: 'italic'
      }
    },
    {
      updateTextStyle: {
        range: { startIndex: 18, endIndex: 22 },
        textStyle: { weightedFontFamily: { fontFamily: 'Roboto Mono' } },
        fields: 'weightedFontFamily'
      }
    },
    {
      updateTextStyle: {
        range: { startIndex: 9, endIndex: 22 },
        textStyle: { link: { url: 'https://example.com' } },
        fields: 'link'
      }
    },
    {
      updateTextStyle: {
        range: { startIndex: 23, endIndex: 27 },
        textStyle: { bold: true },
        fields: 'bold'
      }
    }
  ])
})
