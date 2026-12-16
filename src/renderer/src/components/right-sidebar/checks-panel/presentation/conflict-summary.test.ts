import { expect, it } from 'vitest'
import { buildConflictResolutionCommands } from './conflict-summary'

it('quotes any base branch that a shell could read as more than a name', () => {
  expect(buildConflictResolutionCommands('main', false)).toBe(
    'git fetch origin\ngit merge origin/main'
  )
  expect(buildConflictResolutionCommands('release/1.2_x', false)).toBe(
    'git fetch origin\ngit merge origin/release/1.2_x'
  )
  expect(buildConflictResolutionCommands('$(touch${IFS}pwned)', false)).toBe(
    "git fetch origin\ngit merge 'origin/$(touch${IFS}pwned)'"
  )
  expect(buildConflictResolutionCommands("it's", false)).toBe(
    "git fetch origin\ngit merge 'origin/it'\\''s'"
  )
  expect(buildConflictResolutionCommands('main', true)).toContain('--allow-empty')
})
