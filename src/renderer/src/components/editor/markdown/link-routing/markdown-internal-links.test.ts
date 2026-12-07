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
    column: undefined,
    anchor: 'L10-install'
  })
})

it('keeps the heading fragment of a markdown link and nothing else', () => {
  const anchorOf = (href: string): string | undefined => {
    const target = resolveMarkdownLinkTarget(href, '/repo/README.md', '/repo')
    return target?.kind === 'markdown' ? target.anchor : undefined
  }
  expect(anchorOf('docs/guide.md#install')).toBe('install')
  expect(anchorOf('docs/guide.md#L10')).toBeUndefined()
  expect(anchorOf('docs/guide.md#')).toBeUndefined()
  expect(anchorOf('docs/guide.md')).toBeUndefined()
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

describe('refuses trailing :line links that leave no file name', () => {
  it.each([
    [':30#L5', '/repo/README.md', '/repo'],
    [':30', '/repo/README.md', '/repo'],
    [':30:5', '/repo/README.md', '/repo'],
    ['docs/:30#L5', '/repo/README.md', '/repo'],
    ['docs/:30', '/repo/README.md', '/repo'],
    [String.raw`C:\repo\:30#L5`, String.raw`C:\repo\README.md`, null]
  ])('returns null for %s', (href, source, root) => {
    expect(resolveMarkdownLinkTarget(href, source, root)).toBeNull()
  })

  it('keeps normal :line links that name a file', () => {
    expect(resolveMarkdownLinkTarget('src/a.ts:30', '/repo/README.md', '/repo')).toEqual({
      kind: 'file',
      uri: 'file:///repo/src/a.ts',
      absolutePath: '/repo/src/a.ts',
      relativePath: 'src/a.ts',
      line: 30,
      column: undefined
    })
  })
})

describe('refuses trailing :line links whose final segment is a dot directory', () => {
  it.each([
    ['.:30', '/repo/README.md', '/repo'],
    ['.:30#L5', '/repo/README.md', '/repo'],
    ['.:30:5', '/repo/README.md', '/repo'],
    ['docs/.:30', '/repo/README.md', '/repo'],
    ['docs/.:30#L5', '/repo/README.md', '/repo'],
    ['docs/..:30', '/repo/README.md', '/repo'],
    ['docs/..:30#L5', '/repo/README.md', '/repo'],
    [String.raw`C:\repo\..:30`, String.raw`C:\repo\README.md`, null],
    [String.raw`C:\repo\..:30#L5`, String.raw`C:\repo\README.md`, null]
  ])('returns null for %s', (href, source, root) => {
    expect(resolveMarkdownLinkTarget(href, source, root)).toBeNull()
  })

  it('keeps the upstream Windows root and bare-drive refusals', () => {
    for (const href of [
      String.raw`C:\:30`,
      String.raw`C:\:30#L5`,
      String.raw`C:\repo\:30`,
      String.raw`C:\repo\:30#L5`
    ]) {
      expect(resolveMarkdownLinkTarget(href, String.raw`C:\repo\README.md`, null)).toBeNull()
    }
  })

  it('keeps normal files whose path contains a dot directory', () => {
    expect(
      resolveMarkdownLinkTarget(
        String.raw`C:\repo\..\src\a.ts:30`,
        String.raw`C:\repo\README.md`,
        null
      )
    ).toMatchObject({ kind: 'file', absolutePath: 'C:/src/a.ts', line: 30 })
    expect(
      resolveMarkdownLinkTarget('docs/../src/a.ts:30', '/repo/README.md', '/repo')
    ).toMatchObject({ kind: 'file', absolutePath: '/repo/src/a.ts', line: 30 })
  })
})

// Why: only a whole `.` / `..` segment is refused. A filename that merely contains dots still
// names a file, so widening the matcher must not swallow these controls.
it.each(['...:30', '.hidden:30', 'docs/foo..:30'])(
  'keeps a literal dot-containing file name: %s',
  (href) => {
    const relativePath = href.slice(0, href.lastIndexOf(':30'))
    expect(resolveMarkdownLinkTarget(href, '/repo/README.md', '/repo')).toEqual({
      kind: 'file',
      uri: `file:///repo/${relativePath}`,
      absolutePath: `/repo/${relativePath}`,
      relativePath,
      line: 30,
      column: undefined
    })
  }
)
