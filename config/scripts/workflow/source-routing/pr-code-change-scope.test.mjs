import { expect, it } from 'vitest'
import { classifyPrJobs } from './pr-code-change-scope.mjs'

it.each([
  'src/main/persistence/tracking-repos/worktree-identity-migration.ts',
  'src/main/persistence/tracking-repos/worktree-identity-session-migration.ts'
])('runs cross-version-wire when %s changes', (file) => {
  expect(classifyPrJobs([file])['cross-version-wire']).toBe(true)
})

it('skips cross-version-wire for worktree identity unit test changes alone', () => {
  const file =
    'src/main/persistence/tracking-repos/worktree-identity-migration-field-coverage.test.ts'
  expect(classifyPrJobs([file])['cross-version-wire']).toBe(false)
})
