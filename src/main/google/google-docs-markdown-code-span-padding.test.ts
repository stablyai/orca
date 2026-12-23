import { expect, it } from 'vitest'
import { appendRequests, markdownToDocText } from './google-docs-markdown'

it('strips CommonMark code span padding before computing later style ranges', async () => {
  const requests = await appendRequests('😀 `` `x` `` **b**', 1, false)

  expect(requests[0]).toEqual({ insertText: { location: { index: 1 }, text: '😀 `x` b' } })
  expect(requests).toEqual(
    expect.arrayContaining([
      {
        updateTextStyle: {
          range: { startIndex: 4, endIndex: 7 },
          textStyle: { weightedFontFamily: { fontFamily: 'Roboto Mono' } },
          fields: 'weightedFontFamily'
        }
      },
      {
        updateTextStyle: {
          range: { startIndex: 8, endIndex: 9 },
          textStyle: { bold: true },
          fields: 'bold'
        }
      }
    ])
  )
})

it.each([
  ['`  `', '  '],
  ['` a`', ' a'],
  ['`\ta\t`', '\ta\t'],
  ['`\u00a0a\u00a0`', '\u00a0a\u00a0'],
  ['`  a  `', ' a '],
  ['` \t `', '\t']
])('strips only one ASCII space layer and keeps other whitespace: %j', async (markdown, text) => {
  expect((await markdownToDocText(markdown)).text).toBe(text)
})
