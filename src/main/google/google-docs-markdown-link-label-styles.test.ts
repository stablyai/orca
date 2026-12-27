import { expect, it } from 'vitest'
import { appendRequests, markdownToDocText } from './google-docs-markdown'

it('keeps links clickable when emphasis wraps a link or the surrounding sentence', async () => {
  const requests = await appendRequests(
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
