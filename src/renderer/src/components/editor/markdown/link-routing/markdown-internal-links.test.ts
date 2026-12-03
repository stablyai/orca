import { describe, expect, it } from 'vitest'
import { resolveMarkdownLinkTarget } from './markdown-internal-links'

it('opens a link with a line-range fragment at its first line', () => {
  expect(resolveMarkdownLinkTarget('src/a.ts#L10-L20', '/repo/README.md', '/repo')).toEqual({
    kind: 'file',
    uri: 'file:///repo/src/a.ts',
    absolutePath: '/repo/src/a.ts',
    relativePath: 'src/a.ts',
    line: 10,
    column: undefined
  })
  expect(resolveMarkdownLinkTarget('docs/b.md#L5C3-9', '/repo/README.md', '/repo')).toEqual({
    kind: 'markdown',
    absolutePath: '/repo/docs/b.md',
    relativePath: 'docs/b.md',
    line: 5,
    column: 3
  })
  expect(resolveMarkdownLinkTarget('docs/b.md#L10-install', '/repo/README.md', '/repo')).toEqual({
    kind: 'markdown',
    absolutePath: '/repo/docs/b.md',
    relativePath: 'docs/b.md',
    line: undefined,
    column: undefined
  })
})

describe('strips a trailing :line when the fragment carries a line', () => {
  const file = {
    kind: 'file',
    uri: 'file:///repo/src/a.ts',
    absolutePath: '/repo/src/a.ts',
    relativePath: 'src/a.ts',
    line: 10,
    column: undefined
  }
  it.each([
    ['src/a.ts:30#L10-L20', '/repo/README.md', '/repo', file],
    ['src/a.ts:30:5#L10-L20', '/repo/README.md', '/repo', file],
    [
      'docs/b.md:12#L5C3-9',
      '/repo/README.md',
      '/repo',
      {
        kind: 'markdown',
        absolutePath: '/repo/docs/b.md',
        relativePath: 'docs/b.md',
        line: 5,
        column: 3
      }
    ],
    [
      String.raw`C:\repo\src\a.ts:30#L10-L20`,
      String.raw`C:\repo\README.md`,
      null,
      {
        kind: 'file',
        uri: 'file:///C:/repo/src/a.ts',
        absolutePath: 'C:/repo/src/a.ts',
        line: 10,
        column: undefined
      }
    ]
  ])('%s', (href, source, root, expected) => {
    expect(resolveMarkdownLinkTarget(href, source, root)).toEqual(expected)
  })
})

it('reads a bare % in a link path as a literal', () => {
  expect(resolveMarkdownLinkTarget('100%.md', '/repo/README.md', '/repo')).toEqual({
    kind: 'markdown',
    absolutePath: '/repo/100%.md',
    relativePath: '100%.md',
    line: undefined,
    column: undefined
  })
  expect(resolveMarkdownLinkTarget('growth-50%.png', '/repo/README.md', '/repo')).toEqual({
    kind: 'file',
    uri: 'file:///repo/growth-50%25.png',
    absolutePath: '/repo/growth-50%.png',
    relativePath: 'growth-50%.png',
    line: undefined,
    column: undefined
  })
})

it('decodes percent-escapes in a Windows drive-path link like its /C:/ spelling', () => {
  const expected = {
    kind: 'file',
    uri: 'file:///C:/Users/John%20Smith/a.ts',
    absolutePath: 'C:/Users/John Smith/a.ts',
    line: 3,
    column: undefined
  }
  for (const href of ['C:/Users/John%20Smith/a.ts#L3', '/C:/Users/John%20Smith/a.ts#L3']) {
    expect(resolveMarkdownLinkTarget(href, String.raw`C:\repo\README.md`, null)).toEqual(expected)
  }
})

// #55399: any `:line` suffix that leaves no file name is refused, with or without a `#L…`
// fragment. `docs/:30` used to resolve to its directory; refusing it too is deliberate — a
// link with no file name has nothing to open.
it.each([':30', 'docs/:30#L5', '.:30', 'docs/..:30', 'docs/:30'])(

  'refuses %s instead of resolving to its directory',
  (href) => {
    expect(resolveMarkdownLinkTarget(href, '/repo/README.md', '/repo')).toBeNull()
  }
)

it('still resolves a :line suffix that names a real file', () => {
  expect(resolveMarkdownLinkTarget('docs/b.md:30', '/repo/README.md', '/repo')).toEqual({
    kind: 'markdown',
    absolutePath: '/repo/docs/b.md',
    relativePath: 'docs/b.md',
    line: 30,
    column: undefined
  })
})
