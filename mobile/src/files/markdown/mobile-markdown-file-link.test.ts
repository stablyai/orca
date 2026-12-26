import { describe, expect, it } from 'vitest'
import { mobileMarkdownFileLink } from './mobile-markdown-file-link'

const params = {
  hostId: 'remote-host',
  worktreeId: 'folder-workspace',
  worktreeName: 'Project',
  relativePath: 'docs/notes.md'
}

describe('Markdown preview file links', () => {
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
