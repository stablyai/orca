import { describe, expect, it } from 'vitest'
import { routeMarkdownHref } from '../../components/markdown/links/markdown-href-routing'
import { createNativeChatFileHref } from '../../../../src/shared/native-chat/file-access/native-chat-href-routing'
import { splitFilePathLineSuffix } from '../../components/markdown/links/markdown-file-path-detection'
import { mobileMarkdownFileLink } from './mobile-markdown-file-link'

const params = {
  hostId: 'remote-host',
  worktreeId: 'folder-workspace',
  worktreeName: 'Project',
  relativePath: 'docs/notes.md'
}

describe('Markdown preview file links', () => {
  it('preserves numeric filename suffixes through literal citation routing', () => {
    const route = routeMarkdownHref(createNativeChatFileHref('/tmp/report.docx:12', 'literal'))
    if (route.kind !== 'file') {
      throw new Error('Expected file link')
    }
    expect(splitFilePathLineSuffix(route.pathText, route.pathKind)).toEqual({
      path: '/tmp/report.docx:12',
      line: null,
      column: null
    })
    expect(splitFilePathLineSuffix('/tmp/report.docx:12')).toEqual({
      path: '/tmp/report.docx',
      line: 12,
      column: null
    })
  })

  it('preserves decoded filenames and line targets from rendered links', () => {
    const link = routeMarkdownHref('nested/a%20b.md#L12')
    expect(link.kind).toBe('file')
    if (link.kind !== 'file') {
      throw new Error('Expected file link')
    }
    expect(mobileMarkdownFileLink(params, link.pathText)?.params).toMatchObject({
      relativePath: 'docs/nested/a b.md',
      line: '12'
    })
    expect(mobileMarkdownFileLink(params, '../app.ts:3:4')?.params).toMatchObject({
      relativePath: 'app.ts',
      line: '3',
      column: '4'
    })
  })

  it.each([
    ['src/a.ts:30#L10-L20', 'docs/src/a.ts'],
    ['src/a.ts:30:5#L10-L20', 'docs/src/a.ts'],
    ['notes/b.md:12#L10', 'docs/notes/b.md']
  ])('lets a #L fragment replace a :line path suffix: %s', (href, relativePath) => {
    const link = routeMarkdownHref(href)
    if (link.kind !== 'file') {
      throw new Error('Expected file link')
    }
    expect(mobileMarkdownFileLink(params, link.pathText)?.params).toEqual({
      hostId: 'remote-host',
      worktreeId: 'folder-workspace',
      worktreeName: 'Project',
      source: 'worktree',
      relativePath,
      line: '10'
    })
  })

  it.each([
    '../../private.md',
    '/private.md',
    '~/private.md',
    'C:\\private.md',
    'C:private.md',
    '\\\\host\\file.md',
    '',
    'a\0b'
  ])('refuses paths outside the workspace: %s', (path) =>
    expect(mobileMarkdownFileLink(params, path)).toBeNull()
  )

  it('does not reuse terminal artifact grants for another file', () => {
    expect(mobileMarkdownFileLink({ ...params, source: 'terminalArtifact' }, 'other.md')).toBeNull()
  })
})
