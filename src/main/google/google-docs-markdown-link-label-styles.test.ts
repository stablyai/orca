import { expect, it } from 'vitest'
import { appendRequests, markdownToDocText } from './google-docs-markdown'

it('keeps links clickable when emphasis wraps the link or the surrounding sentence', () => {
  const requests = appendRequests(
    '🔗 **[Plan](https://example.org/plan)** and _see [notes](https://example.org/v2_(draft))_.',
    4,
    true
  )
  expect(requests[0]).toEqual({
    insertText: { location: { index: 4 }, text: '\n🔗 Plan and see notes.' }
  })
  const style = (startIndex: number, endIndex: number, fields: string, textStyle: object) => ({
    updateTextStyle: { range: { startIndex, endIndex }, textStyle, fields }
  })
  expect(requests).toEqual(
    expect.arrayContaining([
      style(8, 12, 'link', { link: { url: 'https://example.org/plan' } }),
      style(8, 12, 'bold', { bold: true }),
      style(17, 26, 'italic', { italic: true }),
      style(21, 26, 'link', { link: { url: 'https://example.org/v2_(draft)' } })
    ])
  )
})

it('styles bold, italic and code inside a link label without writing their markers', () => {
  expect(markdownToDocText('😀 [**Docs** _and_ `code`](https://example.com) **next**')).toEqual({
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
  expect(markdownToDocText('[\\*a\\* `b\\*`](https://example.test)').text).toBe('*a* b\\*')
})

it('keeps markers that cannot open or close emphasis in a label literal', () => {
  for (const line of [
    'glob *.ts and *.js',
    '**foo **bar',
    'a _b _ c',
    '** a**',
    '__ a__',
    'src/**/*.ts',
    '**/*.ts',
    '**/*.{ts,tsx}'
  ]) {
    expect(markdownToDocText(`[${line}](https://x.test)`)).toEqual({
      text: line,
      paragraphs: [{ start: 0, end: line.length }],
      spans: [{ start: 0, end: line.length, link: 'https://x.test' }]
    })
  }
  expect(markdownToDocText('[**a ** b**](https://x.test)').text).toBe('a ** b')
  // Outside a link the looser rule stays, so bold that ends in a space is still bold.
  expect(markdownToDocText('**Note: **text').spans).toEqual([{ start: 0, end: 6, bold: true }])
})

it('scans a label of escaped-space bold openers once', () => {
  // Backtracking over each rejected closer made this quadratic: seconds at this size.
  const label = '**a\\ '.repeat(50_000)
  expect(markdownToDocText(`[${label}](https://x.test)`).spans).toEqual([
    { start: 0, end: label.length, link: 'https://x.test' }
  ])
})
