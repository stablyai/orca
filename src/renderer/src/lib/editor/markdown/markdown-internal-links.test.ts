import { describe, expect, it } from 'vitest'
import { resolveImageAbsolutePath } from '@/components/editor/markdown/link-routing/markdown-preview-links'
import { repositoryRootHref, resolveMarkdownLinkTarget } from './markdown-internal-links'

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

it.each([
  [
    '/docs/a%20b.md#setup',
    '/my repo/docs/x.md',
    '/my repo',
    'file:///my%20repo/docs/a%20b.md#setup'
  ],
  ['/docs/a.md:12', String.raw`C:\repo\x.md`, String.raw`C:\repo`, 'file:///C:/repo/docs/a.md:12'],
  [
    '/docs/a.md',
    String.raw`\\wsl.localhost\Ubuntu\repo\x.md`,
    String.raw`\\wsl.localhost\Ubuntu\repo`,
    'file://wsl.localhost/Ubuntu/repo/docs/a.md'
  ],
  [
    '/docs/a.md',
    String.raw`\\nas@SSL\share\repo\x.md`,
    String.raw`\\nas@SSL\share\repo`,
    'file:///%2Fnas%40SSL/share/repo/docs/a.md'
  ],
  [
    '/docs/a.md',
    String.raw`\\localhost\share\repo\README.md`,
    String.raw`\\localhost\share\repo`,
    'file:///%2Flocalhost/share/repo/docs/a.md'
  ],
  // Already absolute, in another folder, on another host, or relative: the href keeps its meaning.
  ['/repo/docs/a.md', '/repo/x.md', '/repo', null],
  ['/C:/repo/docs/a.md', String.raw`C:\repo\x.md`, String.raw`C:\repo`, null],
  ['/../main/a.md', '/repo/x.md', '/repo', null],
  ['/docs%2F..%2F..%2Fmain/a.md', '/repo/x.md', '/repo', null],
  ['/docs%5C..%5C..%5Cmain/a.md', String.raw`C:\repo\x.md`, String.raw`C:\repo`, null],
  ['/docs/a.md', '/notes/x.md', '/repo', null],
  ['//example.com/a.md', '/repo/x.md', '/repo', null],
  ['docs/a.md', '/repo/x.md', '/repo', null]
])('reads %s in %s from the repository root %s', (href, source, root, expected) => {
  expect(repositoryRootHref(href, source, root)).toBe(expected)
})

describe('resolves local links in folders with a # in the name', () => {
  it.each([
    [
      'docs/C#/guide.md',
      '/repo/README.md',
      '/repo',
      { kind: 'markdown', absolutePath: '/repo/docs/C#/guide.md', relativePath: 'docs/C#/guide.md' }
    ],
    [
      '/repo/docs/C#/guide.md',
      '/repo/README.md',
      '/repo',
      { kind: 'markdown', absolutePath: '/repo/docs/C#/guide.md', relativePath: 'docs/C#/guide.md' }
    ],
    [
      'docs/C#/guide.md#L4',
      '/repo/README.md',
      '/repo',
      {
        kind: 'markdown',
        absolutePath: '/repo/docs/C#/guide.md',
        relativePath: 'docs/C#/guide.md',
        line: 4
      }
    ],
    [
      'docs/C#/guide.md#C#-heading',
      '/repo/README.md',
      '/repo',
      {
        kind: 'markdown',
        absolutePath: '/repo/docs/C#/guide.md',
        relativePath: 'docs/C#/guide.md',
        anchor: 'C#-heading'
      }
    ],
    [
      'bin/worker#v1.2',
      '/repo/README.md',
      '/repo',
      {
        kind: 'file',
        uri: 'file:///repo/bin/worker#v1.2',
        absolutePath: '/repo/bin/worker',
        relativePath: 'bin/worker',
        anchor: 'v1.2'
      }
    ],
    [
      'docs/guide.md:12#api.get',
      '/repo/README.md',
      '/repo',
      {
        kind: 'markdown',
        absolutePath: '/repo/docs/guide.md',
        relativePath: 'docs/guide.md',
        line: 12,
        anchor: 'api.get'
      }
    ],
    [
      'C:/repo/docs/C#/guide.md#L4',
      String.raw`C:\repo\README.md`,
      String.raw`C:\repo`,
      {
        kind: 'markdown',
        absolutePath: 'C:/repo/docs/C#/guide.md',
        relativePath: 'docs/C#/guide.md',
        line: 4
      }
    ],
    [
      ' https://app.example.com/#/route',
      '/repo/README.md',
      '/repo',
      { kind: 'external', url: 'https://app.example.com/#/route' }
    ]
  ])('%s', (href, source, root, expected) => {
    expect(resolveMarkdownLinkTarget(href, source, root)).toEqual(expected)
  })

  it('keeps a repository-root link in a # folder pointing at the repository', () => {
    const rootHref = repositoryRootHref('/docs/C#/guide.md', '/repo/x.md', '/repo')
    expect(rootHref).toBe('file:///repo/docs/C#/guide.md')
    expect(resolveMarkdownLinkTarget(rootHref ?? '', '/repo/x.md', '/repo')).toEqual({
      kind: 'markdown',
      absolutePath: '/repo/docs/C#/guide.md',
      relativePath: 'docs/C#/guide.md'
    })
  })

  it.each([
    ['images/C#/pic.png', '/repo/README.md', '/repo/images/C#/pic.png'],
    ['C:/repo/images/C#/pic.png', String.raw`C:\repo\README.md`, 'C:/repo/images/C#/pic.png']
  ])('finds the local image %s', (src, source, expected) => {
    expect(resolveImageAbsolutePath(src, source)).toBe(expected)
  })
})
