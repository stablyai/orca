import { expect, it } from 'vitest'
import { markdownToDocText } from './google-docs-markdown'

it('keeps file globs literal alongside italic text', async () => {
  expect(await markdownToDocText('Run *both* *.ts and *.js')).toMatchObject({
    text: 'Run both *.ts and *.js',
    spans: [{ start: 4, end: 8, italic: true }]
  })
  for (const glob of ['src/**/*.ts', '**/*.ts and *.js', '*.ts and *.js', 'rm *.tmp *.bak']) {
    expect(await markdownToDocText(glob)).toMatchObject({ text: glob, spans: [] })
  }
})

it('keeps double-star globs out of bold and italics', async () => {
  for (const text of [
    'Rename src/**/*.test.ts to e2e/**/*.spec.ts',
    'src/**.ts and lib/**.tsx',
    'Move src/**/a.ts and lib/**/b.ts'
  ]) {
    expect(await markdownToDocText(text)).toMatchObject({ text, spans: [] })
  }
  expect(await markdownToDocText('**src/**/x**')).toMatchObject({
    text: 'src/**/x',
    spans: [{ start: 0, end: 8, bold: true }]
  })
  expect(await markdownToDocText('See **https://x.com/**.')).toMatchObject({
    text: 'See https://x.com/.',
    spans: [{ start: 4, end: 18, bold: true }]
  })
})

it('still opens italics on a star after a word-led or escaped star', async () => {
  expect(await markdownToDocText('**foo*')).toMatchObject({
    text: '*foo',
    spans: [{ start: 1, end: 4, italic: true }]
  })
  expect(await markdownToDocText(String.raw`\**.foo*`)).toMatchObject({
    text: '*.foo',
    spans: [{ start: 1, end: 5, italic: true }]
  })
  expect(await markdownToDocText('**bold***italic*')).toMatchObject({
    text: 'bolditalic',
    spans: [
      { start: 0, end: 4, bold: true },
      { start: 4, end: 10, italic: true }
    ]
  })
})
