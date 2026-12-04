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
