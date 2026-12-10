import { expect, it, vi } from 'vitest'
import type { GitStatusEntry } from '../../../../../../shared/git/status/git-status-types'
import { openUncommittedEntry } from './open-uncommitted-entry'

const worktree = String.raw`\\wsl.localhost\Ubuntu\home\u\repo`

function open(entry: GitStatusEntry) {
  const state = {
    trackConflictPath: vi.fn(),
    openConflictFile: vi.fn(),
    openFile: vi.fn(),
    openDiff: vi.fn()
  }
  openUncommittedEntry(state, 'wt-1', worktree, entry)
  return state
}

it('opens the diff of a WSL file at the name the share lists', () => {
  const { openDiff } = open({ path: 'docs/What is this?.md', area: 'unstaged', status: 'modified' })

  expect(openDiff.mock.calls[0].slice(1, 3)).toEqual([
    `${worktree}\\docs\\What is this.md`,
    'docs/What is this?.md'
  ])
})

it('previews an untracked WSL markdown file at the name the share lists', () => {
  const { openFile } = open({ path: 'What is this?.md', area: 'unstaged', status: 'untracked' })

  expect(openFile.mock.calls[0][0]).toMatchObject({
    filePath: `${worktree}\\What is this.md`,
    relativePath: 'What is this?.md'
  })
})
