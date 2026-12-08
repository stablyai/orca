import { expect, it } from 'vitest'
import { appendRequests } from './google-docs-markdown'

it('removes only code-span padding and keeps the inserted text and style ranges aligned', () => {
  const requests = appendRequests('😀 `` `name` `` **bold** [link](https://example.test)', 5, true)
  expect(requests).toEqual(
    expect.arrayContaining([
      {
        insertText: {
          location: { index: 5 },
          text: '\n😀 `name` bold link'
        }
      },
      {
        updateTextStyle: {
          range: { startIndex: 9, endIndex: 15 },
          textStyle: { weightedFontFamily: { fontFamily: 'Roboto Mono' } },
          fields: 'weightedFontFamily'
        }
      },
      {
        updateTextStyle: {
          range: { startIndex: 16, endIndex: 20 },
          textStyle: { bold: true },
          fields: 'bold'
        }
      },
      {
        updateTextStyle: {
          range: { startIndex: 21, endIndex: 25 },
          textStyle: { link: { url: 'https://example.test' } },
          fields: 'link'
        }
      }
    ])
  )

  for (const [markdown, text] of [
    ['``  `x`  ``', ' `x` '],
    ['`   `', '   '],
    ['` leading`', ' leading'],
    ['`trailing `', 'trailing '],
    ['`\tcode\t`', '\tcode\t'],
    ['`\u00a0code\u00a0`', '\u00a0code\u00a0'],
    ['` \t `', '\t']
  ] as const) {
    expect(appendRequests(markdown, 1, false)[0]).toEqual({
      insertText: { location: { index: 1 }, text }
    })
  }
})
