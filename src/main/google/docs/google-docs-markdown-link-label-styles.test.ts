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

it('styles bold and italic together without writing the inner markers', async () => {
  expect(
    await markdownToDocText('***Important:*** read **_this_** and **bold *italic* text**')
  ).toMatchObject({
    text: 'Important: read this and bold italic text',
    spans: [
      { start: 0, end: 10, bold: true },
      { start: 0, end: 10, italic: true },
      { start: 16, end: 20, bold: true },
      { start: 16, end: 20, italic: true },
      { start: 25, end: 41, bold: true },
      { start: 30, end: 36, italic: true }
    ]
  })
  expect(await markdownToDocText('*italic **bold** text* and ___both___')).toMatchObject({
    text: 'italic bold text and both',
    spans: [
      { start: 0, end: 16, italic: true },
      { start: 7, end: 11, bold: true },
      { start: 21, end: 25, bold: true },
      { start: 21, end: 25, italic: true }
    ]
  })
  // Bold that ends where italic starts stays two separate styles.
  expect(await markdownToDocText('**bold***italic*')).toMatchObject({
    text: 'bolditalic',
    spans: [
      { start: 0, end: 4, bold: true },
      { start: 4, end: 10, italic: true }
    ]
  })
  // A star in a code span never closes italic inside bold.
  expect(await markdownToDocText('**a *b `*` c* d**')).toMatchObject({
    text: 'a *b * c* d',
    spans: [
      { start: 5, end: 6, code: true },
      { start: 0, end: 11, bold: true }
    ]
  })
})

it('adds the second style only where bold and italic meet, leaving other styled text as it was', async () => {
  // A link, a URL, a dunder, a glob and arithmetic inside bold stay as written.
  for (const inner of [
    '[docs](https://example.test/_hidden_/)',
    'see [the *docs*](https://example.test/x)',
    'see <https://example.test/_a_/> or https://example.test/_b_/x*y*z',
    '.https://example.test/[*a* b',
    'See [*docs* https://x.test](https://y.test)',
    'See [*docs* <https://x.test>](https://y.test)',
    'See [*docs* [x]](https://y.test)',
    'call __init__ here',
    'src/*.ts and lib/*.ts',
    '2*3*4'
  ]) {
    expect(await markdownToDocText(`**${inner}**`)).toMatchObject({
      text: inner,
      spans: [{ start: 0, end: inner.length, bold: true }]
    })
  }
  expect(await markdownToDocText('**See [*docs* `]`](https://y.test)**')).toMatchObject({
    text: 'See [*docs* ]](https://y.test)',
    spans: [
      { start: 12, end: 13, code: true },
      { start: 0, end: 30, bold: true }
    ]
  })
  expect(await markdownToDocText('*call __init__ here*')).toMatchObject({
    text: 'call __init__ here',
    spans: [{ start: 0, end: 18, italic: true }]
  })
  // A third star that opens italic of its own still does.
  expect(await markdownToDocText('***bold***italic**')).toMatchObject({
    text: '*bolditalic*',
    spans: [
      { start: 0, end: 5, bold: true },
      { start: 5, end: 11, italic: true }
    ]
  })
  // A label that wraps is still one link.
  expect(await markdownToDocText('**see [the\n*docs*](https://example.test/x)**')).toMatchObject({
    text: 'see [the *docs*](https://example.test/x)',
    spans: [{ start: 0, end: 40, bold: true }]
  })
  // Italic around bold passes a link whole, stars in its address included.
  expect(
    await markdownToDocText('*See **setup** in [docs](https://example.test/_a_/b*c*d)*')
  ).toMatchObject({
    text: 'See setup in docs',
    spans: [
      { start: 0, end: 17, italic: true },
      { start: 4, end: 9, bold: true },
      { start: 13, end: 17, link: 'https://example.test/_a_/b*c*d' }
    ]
  })
  // Blanks and a glob are not runs.
  for (const text of ['Name: _____.', '*(**src/**/*.ts']) {
    expect(await markdownToDocText(text)).toMatchObject({ text, spans: [] })
  }
  // Italic around bold that also holds `_italic_` stays as it was.
  expect(await markdownToDocText('*1. **Done** (`orca status`) _now_.*')).toMatchObject({
    text: '*1. Done (orca status) now.*',
    spans: [
      { start: 4, end: 8, bold: true },
      { start: 10, end: 21, code: true },
      { start: 23, end: 26, italic: true }
    ]
  })
  // A closing star that pairs with a later one still does.
  expect(await markdownToDocText('*a **b** c*) d*')).toMatchObject({
    text: '*a b c) d',
    spans: [
      { start: 3, end: 4, bold: true },
      { start: 6, end: 9, italic: true }
    ]
  })
  // A mark at a label's edge that touches the next word is no run.
  expect(await markdownToDocText('[**_d_**](https://example.test)x')).toMatchObject({
    text: '_d_x',
    spans: [
      { start: 0, end: 3, bold: true },
      { start: 0, end: 3, link: 'https://example.test' }
    ]
  })
})

it('converts an unclosed italic before many links without hanging', async () => {
  // Why: #85807 once took over 60 s on this line under Node (time doubled per link).
  const line = `*a **b** [x](https://x.test/a*b) ${'[x](https://x.test) '.repeat(40)}`
  const started = performance.now()
  const { text } = await markdownToDocText(line)
  expect(performance.now() - started).toBeLessThan(500)
  expect(text).toBe(`*a b x ${'x '.repeat(40)}`.trimEnd())
})

it('converts a paragraph with more than 125,000 styled runs', async () => {
  // Why: spreading that many spans into one call threw a RangeError.
  const { spans } = await markdownToDocText('**a** '.repeat(130_000))
  expect(spans).toHaveLength(130_000)
})

it('preserves quoted file patterns and style offsets in a linked image label', async () => {
  expect(
    await markdownToDocText(
      '🛠 [![*Run rg --glob "**/__tests__/*.ts" --glob "**/src/*.tsx"*](ci.svg)](https://example.com/run) **next**'
    )
  ).toMatchObject({
    text: '🛠 Run rg --glob "**/__tests__/*.ts" --glob "**/src/*.tsx" next',
    spans: [
      { start: 3, end: 58, italic: true },
      { start: 3, end: 58, link: 'https://example.com/run' },
      { start: 59, end: 63, bold: true }
    ]
  })
})
