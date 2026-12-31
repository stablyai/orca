import { expect, it } from 'vitest'
import { markdownToDocText } from './google-docs-markdown'

it('keeps the path after nested parentheses in a link destination', async () => {
  expect(
    await markdownToDocText('See [map](https://example.test/api/map(fn(x))/docs) now.')
  ).toMatchObject({
    text: 'See map now.',
    spans: [{ start: 4, end: 7, link: 'https://example.test/api/map(fn(x))/docs' }]
  })
})

it('links an address written in angle brackets and keeps malformed ones literal', async () => {
  expect(
    await markdownToDocText(
      'See [Orca](<https://en.wikipedia.org/wiki/Orca_(film)>), [u](<https://x.com/a)b>), and [b](<https://x.com/b> "B").'
    )
  ).toMatchObject({
    text: 'See Orca, u, and b.',
    spans: [
      { start: 4, end: 8, link: 'https://en.wikipedia.org/wiki/Orca_(film)' },
      { start: 10, end: 11, link: 'https://x.com/a)b' },
      { start: 17, end: 18, link: 'https://x.com/b' }
    ]
  })

  expect(
    await markdownToDocText('[open](<https://x.com/a) [sp](<https://x.com/a b>)')
  ).toMatchObject({
    text: '[open](<https://x.com/a) [sp](<https://x.com/a b>)',
    spans: []
  })
  expect(await markdownToDocText('[bad](<https://x)[good](https://y)')).toMatchObject({
    text: '[bad](<https://x)good',
    spans: [{ start: 17, end: 21, link: 'https://y' }]
  })
})

it('links a bare address in angle brackets without the brackets, but not code, sums or tags', async () => {
  expect(
    await markdownToDocText(
      'See <https://example.test/a_b?x=1&amp;y=2> or `<https://x.test>` **now**'
    )
  ).toMatchObject({
    text: 'See https://example.test/a_b?x=1&y=2 or <https://x.test> now',
    spans: [
      { start: 4, end: 36, link: 'https://example.test/a_b?x=1&y=2' },
      { start: 40, end: 56, code: true },
      { start: 57, end: 60, bold: true }
    ]
  })
  expect(await markdownToDocText(String.raw`<https://example.test/a?x=1\&amp;y=2>`)).toMatchObject({
    text: String.raw`https://example.test/a?x=1\&y=2`,
    spans: [{ start: 0, end: 31, link: String.raw`https://example.test/a?x=1\&y=2` }]
  })
  expect(await markdownToDocText('a < b > c, <div> **end**')).toMatchObject({
    text: 'a < b > c, <div> end',
    spans: [{ start: 17, end: 20, bold: true }]
  })
})

it('keeps title delimiters and escapes out of the linked text and URL', async () => {
  const result = await markdownToDocText(
    "[Map](https://example.test/a 'Ada\\'s trip') [API](<https://example.test/b> (Guide))"
  )
  expect(result).toMatchObject({
    text: 'Map API',
    spans: [
      { start: 0, end: 3, link: 'https://example.test/a' },
      { start: 4, end: 7, link: 'https://example.test/b' }
    ]
  })
})

it('links destinations with uppercase or mixed-case HTTP(S) schemes', async () => {
  expect(
    await markdownToDocText(
      'See [Docs](HTTPS://example.test/Guide), [API](HTTP://example.test/v1), and [Spec](<Https://example.test/a_(b)>).'
    )
  ).toMatchObject({
    text: 'See Docs, API, and Spec.',
    spans: [
      { start: 4, end: 8, link: 'HTTPS://example.test/Guide' },
      { start: 10, end: 13, link: 'HTTP://example.test/v1' },
      { start: 19, end: 23, link: 'Https://example.test/a_(b)' }
    ]
  })
})

it('links bare and angle-bracket destinations padded with spaces inside parentheses', async () => {
  expect(
    await markdownToDocText(
      'See [Guide]( https://example.test/guide ), [Notes](https://example.test/notes ), [API]( <https://example.test/api> ), and [Ref]( <https://example.test/ref> "Ref" ).'
    )
  ).toMatchObject({
    text: 'See Guide, Notes, API, and Ref.',
    spans: [
      { start: 4, end: 9, link: 'https://example.test/guide' },
      { start: 11, end: 16, link: 'https://example.test/notes' },
      { start: 18, end: 21, link: 'https://example.test/api' },
      { start: 27, end: 30, link: 'https://example.test/ref' }
    ]
  })
})

it('writes file and heading links as their label, mail links with the address, and keeps other addresses', async () => {
  expect(
    await markdownToDocText(
      '[Ann](mailto:ann@example.test), [Bo@example.test](mailto:bo@example.test), [joann@example.test](mailto:ann@example.test), [a](./a.md), [b](docs/b.md), [Use](#use) **now** [Cy <cy@example.test>](mailto:cy@example.test)'
    )
  ).toMatchObject({
    text: 'Ann (ann@example.test), Bo@example.test, joann@example.test (ann@example.test), a, b, Use now Cy <cy@example.test>',
    spans: [{ start: 90, end: 93, bold: true }]
  })
  const kept =
    '[Orca](orca.test) [local](localhost:3000) [cdn](//cdn.test/a) [r](README.md) [call](tel:+15550100) [run](javascript:go) run[name](./event)'
  expect(await markdownToDocText(kept)).toMatchObject({ text: kept, spans: [] })
})
