import { expect, it } from 'vitest'
import { markdownToDocText } from './google-docs-markdown'

it('keeps file globs literal alongside italic text', () => {
  expect(markdownToDocText('Run *both* *.ts and *.js')).toMatchObject({
    text: 'Run both *.ts and *.js',
    spans: [{ start: 4, end: 8, italic: true }]
  })
  for (const glob of ['src/**/*.ts', '**/*.ts and *.js', '*.ts and *.js', 'rm *.tmp *.bak']) {
    expect(markdownToDocText(glob)).toMatchObject({ text: glob, spans: [] })
  }
})

it('still opens italics on a star after a word-led or escaped star', () => {
  expect(markdownToDocText('**foo*')).toMatchObject({
    text: '*foo',
    spans: [{ start: 1, end: 4, italic: true }]
  })
  expect(markdownToDocText(String.raw`\**.foo*`)).toMatchObject({
    text: '*.foo',
    spans: [{ start: 1, end: 5, italic: true }]
  })
  expect(markdownToDocText('**bold***italic*')).toMatchObject({
    text: 'bolditalic',
    spans: [
      { start: 0, end: 4, bold: true },
      { start: 4, end: 10, italic: true }
    ]
  })
})
