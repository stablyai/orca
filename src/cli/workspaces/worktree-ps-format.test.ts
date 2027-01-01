import { expect, it } from 'vitest'
import { shortWorktreePsBranch } from './worktree-ps-format'

it('strips only the local heads namespace from worktree ps branches', () => {
  expect(shortWorktreePsBranch('refs/heads/feat/schema')).toBe('feat/schema')
  expect(shortWorktreePsBranch('refs/heads/')).toBe('')
  expect(shortWorktreePsBranch('main')).toBe('main')
  expect(shortWorktreePsBranch('refs/tags/v1.0.0')).toBe('refs/tags/v1.0.0')
  expect(shortWorktreePsBranch('refs/remotes/origin/main')).toBe('refs/remotes/origin/main')
  expect(shortWorktreePsBranch('')).toBe('')
})
