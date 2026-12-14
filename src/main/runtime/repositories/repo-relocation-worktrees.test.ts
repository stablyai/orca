import { expect, it } from 'vitest'
import { resolveWorktreeLink } from './repo-relocation-worktrees'

it('resolves absolute and relative Git links inside the owning WSL distribution', () => {
  const base = String.raw`\\wsl.localhost\Ubuntu\home\app`
  const target = String.raw`\\wsl.localhost\Ubuntu\home\branch\.git`
  expect(resolveWorktreeLink(base, '/home/branch/.git')).toBe(target)
  expect(resolveWorktreeLink(base, '../branch/.git')).toBe(target)
  expect(() =>
    resolveWorktreeLink(base, String.raw`\\wsl.localhost\Debian\home\branch\.git`)
  ).toThrow()
  expect(() => resolveWorktreeLink(base, 'C:/branch/.git')).toThrow()
})
