import { expect, it } from 'vitest'
import { buildConflictResolutionCommands } from './conflict-summary'

it('quotes any base branch that a shell could read as more than a name', () => {
  const merge = (base: string, windows: boolean) =>
    buildConflictResolutionCommands(base, false, windows).split('\n')[1]
  expect(merge('main', false)).toBe('git merge origin/main')
  expect(merge('release/1.2_x', true)).toBe('git merge origin/release/1.2_x')
  expect(merge('$(touch${IFS}pwned)', false)).toBe("git merge 'origin/$(touch${IFS}pwned)'")
  expect(merge("it's", false)).toBe("git merge 'origin/it'\\''s'")
  expect(merge("it's&calc", true)).toBe("git merge 'origin/it''s&calc'")
  expect(merge('a’b', true)).toBe("git merge 'origin/a’’b'")
  expect(buildConflictResolutionCommands('main', true, false)).toContain('--allow-empty')
})
