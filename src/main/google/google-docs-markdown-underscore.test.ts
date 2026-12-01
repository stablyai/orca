import { expect, it } from 'vitest'
import { markdownToDocText } from './google-docs-markdown'

it('keeps the underscores inside a word written outside ASCII', () => {
  for (const line of ['첨부: 회의록_2024_최종.docx', 'हिंदी_नोट्स_ फ़ाइल', 'cafe\u0301_note_ x']) {
    expect(markdownToDocText(line)).toMatchObject({ text: line, spans: [] })
  }
  expect(markdownToDocText('_강조_ 표시')).toMatchObject({
    text: '강조 표시',
    spans: [{ start: 0, end: 2, italic: true }]
  })
})
