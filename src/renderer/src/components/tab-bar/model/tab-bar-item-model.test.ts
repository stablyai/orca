import { describe, expect, it } from 'vitest'
import { buildStatusMap } from '../../../../../shared/git/status/git-path-decoration'
import { resolveEditorTabGitStatus } from './tab-bar-item-model'

describe('resolveEditorTabGitStatus', () => {
  const statuses = buildStatusMap([
    { path: 'docs\\guide.md', status: 'untracked' },
    { path: 'docs/guide.md', status: 'modified' },
    { path: 'src/app.ts', status: 'modified' }
  ])

  it('keeps a POSIX backslash name apart from the same path with a slash', () => {
    expect(
      resolveEditorTabGitStatus(
        { mode: 'edit', relativePath: 'docs\\guide.md', filePath: '/repo/docs\\guide.md' },
        statuses
      )
    ).toBe('untracked')
    expect(
      resolveEditorTabGitStatus(
        { mode: 'edit', relativePath: 'docs/guide.md', filePath: '/repo/docs/guide.md' },
        statuses
      )
    ).toBe('modified')
  })

  it('leaves a clean POSIX backslash name undecorated next to a modified slash path', () => {
    expect(
      resolveEditorTabGitStatus(
        { mode: 'edit', relativePath: 'docs\\guide.md', filePath: '/repo/docs\\guide.md' },
        buildStatusMap([{ path: 'docs/guide.md', status: 'modified' }])
      )
    ).toBeNull()
  })

  it('matches a Windows tab path with backslashes to the git path', () => {
    expect(
      resolveEditorTabGitStatus(
        { mode: 'edit', relativePath: 'src\\app.ts', filePath: 'C:\\repo\\src\\app.ts' },
        statuses
      )
    ).toBe('modified')
  })
})
