import { expect, it } from 'vitest'
import { markdownToDocText } from './google-docs-markdown'

it('drops the optional closing hashes of a heading but keeps hashes that are text', async () => {
  const cases: [string, string][] = [
    ['## Changelog ##', 'Changelog'],
    ['# Title #\t #', 'Title #'],
    ['### foo ###   ', 'foo'],
    ['## ##', ''],
    ['## C#', 'C#'],
    ['## foo#', 'foo#'],
    ['### foo ### b', 'foo ### b'],
    ['## title \\#', 'title #'],
    ['### foo \\###', 'foo ###'],
    ['## foo #\\##', 'foo ###']
  ]
  for (const [markdown, text] of cases) {
    expect((await markdownToDocText(markdown)).text, markdown).toBe(text)
  }
  expect(await markdownToDocText('## **C#** ##')).toEqual({
    text: 'C#',
    paragraphs: [{ start: 0, end: 2, heading: 2 }],
    spans: [{ start: 0, end: 2, bold: true }]
  })
})
