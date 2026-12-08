import { expect, it } from 'vitest'
import { hasClaudeStartupNotice } from './claude-startup-notice'

it('sees a one-time notice over the composer, never the bare composer it leaves', () => {
  const notice = [
    '  Autocompact now defaults to 400k tokens',
    '  Auto will now compact near 400k tokens instead of 1M.',
    '  ❯ Apply (all models)',
    '    Apply (Opus 5.5 only)',
    '    Keep 1M',
    '  …ease carry out this task. [Pasted text #1 +67 lines]',
    '  ↑/↓ to choose · Esc to close · Closes in 1s'
  ]
  const after = [
    '● Auto now compacts near 400k tokens · /autocompact 1m to opt out',
    '❯ ',
    '  ⏵⏵ auto mode on (shift+tab to cycle)'
  ]
  expect(hasClaudeStartupNotice(notice)).toBe(true)
  expect(hasClaudeStartupNotice(after)).toBe(false)
})
