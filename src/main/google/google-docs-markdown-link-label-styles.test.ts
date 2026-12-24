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

it('keeps markers that cannot open or close emphasis in a label literal', async () => {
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
    expect(await markdownToDocText(`[${line}](https://x.test)`)).toEqual({
      text: line,
      paragraphs: [{ start: 0, end: line.length }],
      spans: [{ start: 0, end: line.length, link: 'https://x.test' }]
    })
  }
  expect((await markdownToDocText('[**a ** b**](https://x.test)')).text).toBe('a ** b')
  // Outside a link the looser rule stays, so bold that ends in a space is still bold.
  expect((await markdownToDocText('**Note: **text')).spans).toEqual([
    { start: 0, end: 6, bold: true }
  ])
})

it('scans a label of escaped-space bold openers once', async () => {
  // Backtracking over each rejected closer made this quadratic: seconds at this size.
  const label = '**a\\ '.repeat(50_000)
  expect((await markdownToDocText(`[${label}](https://x.test)`)).spans).toEqual([
    { start: 0, end: label.length, link: 'https://x.test' }
  ])
})
