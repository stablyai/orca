import { expect, it } from 'vitest'
import { markdownToDocText } from './google-docs-markdown'

it('keeps the underscores inside a word written outside ASCII', async () => {
  for (const line of ['첨부: 회의록_2024_최종.docx', 'हिंदी_नोट्स_ फ़ाइल', 'cafe\u0301_note_ x']) {
    expect(await markdownToDocText(line)).toMatchObject({ text: line, spans: [] })
  }
  expect(await markdownToDocText('_강조_ 표시')).toMatchObject({
    text: '강조 표시',
    spans: [{ start: 0, end: 2, italic: true }]
  })
})

it('keeps double underscores inside a word, as it does single ones', async () => {
  expect(await markdownToDocText('Set APP__DATABASE__URL first')).toMatchObject({
    text: 'Set APP__DATABASE__URL first',
    spans: []
  })
  expect(await markdownToDocText('__Note__ here')).toMatchObject({
    text: 'Note here',
    spans: [{ start: 0, end: 4, bold: true }]
  })
  expect(await markdownToDocText('if __name__ == "__main__":')).toMatchObject({
    text: 'if name == "main":',
    spans: [
      { start: 3, end: 7, bold: true },
      { start: 12, end: 16, bold: true }
    ]
  })
  expect(await markdownToDocText('__foo__bar __baz__')).toMatchObject({
    text: '__foo__bar baz',
    spans: [{ start: 11, end: 14, bold: true }]
  })
  expect(await markdownToDocText('__foo___')).toMatchObject({
    text: 'foo_',
    spans: [{ start: 0, end: 3, bold: true }]
  })
})
