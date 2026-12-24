import { expect, it } from 'vitest'
import { computeValidatedBranchName } from './worktree-branch-name'

it('validates a custom prefix against the platform of the Git that creates the branch', () => {
  const settings = { branchPrefix: 'custom', branchPrefixCustom: 'team./feat' } as const
  expect(computeValidatedBranchName('x', settings, null, 'linux')).toBe('team./feat/x')
  expect(() => computeValidatedBranchName('x', settings, null, 'win32')).toThrow()
})
