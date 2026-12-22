import { expect, it } from 'vitest'
import { markdownToDocText } from './google-docs-markdown'

it('keeps the parentheses that belong to a link address', () => {
  expect(
    markdownToDocText('See [Orca](https://en.wikipedia.org/wiki/Orca_(disambiguation)) first.')
  ).toMatchObject({
    text: 'See Orca first.',
    spans: [{ start: 4, end: 8, link: 'https://en.wikipedia.org/wiki/Orca_(disambiguation)' }]
  })
})

it('keeps the path after nested parentheses in a link destination', () => {
  expect(
    markdownToDocText('See [map](https://example.test/api/map(fn(x))/docs) now.')
  ).toMatchObject({
    text: 'See map now.',
    spans: [{ start: 4, end: 7, link: 'https://example.test/api/map(fn(x))/docs' }]
  })
})

it('still ends a link address at the parenthesis that closes it', () => {
  expect(
    markdownToDocText('See [a](https://example.com/a) (and [b](https://example.com/b)).')
  ).toMatchObject({
    text: 'See a (and b).',
    spans: [
      { start: 4, end: 5, link: 'https://example.com/a' },
      { start: 11, end: 12, link: 'https://example.com/b' }
    ]
  })
})

it('still links an address with an unmatched parenthesis', () => {
  expect(markdownToDocText('[t](https://x.com/a(b)')).toMatchObject({
    text: 't',
    spans: [{ start: 0, end: 1, link: 'https://x.com/a(b' }]
  })
})

it('links a link that has a quoted title, leaving the title out', () => {
  expect(markdownToDocText('See [docs](https://x.com/a "The docs") now.')).toMatchObject({
    text: 'See docs now.',
    spans: [{ start: 4, end: 8, link: 'https://x.com/a' }]
  })
})

it('links an address written in angle brackets and keeps malformed ones literal', () => {
  expect(
    markdownToDocText(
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

  expect(markdownToDocText('[open](<https://x.com/a) [sp](<https://x.com/a b>)')).toMatchObject({
    text: '[open](<https://x.com/a) [sp](<https://x.com/a b>)',
    spans: []
  })
  expect(markdownToDocText('[bad](<https://x)[good](https://y)')).toMatchObject({
    text: '[bad](<https://x)good',
    spans: [{ start: 17, end: 21, link: 'https://y' }]
  })
})

it('keeps title delimiters and escapes out of the linked text and URL', () => {
  const result = markdownToDocText(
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
