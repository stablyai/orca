import { expect, it } from 'vitest'
import { parseGuestWorktrees } from './wsl-move-guest-worktrees'

it('reads no worktrees from an answer that was cut off, so none counts as gone', () => {
  const answer = 'mount C /mnt/c\nhere /home/me/app\nmissing /mnt/c/trees/wt\nend\n'

  expect(parseGuestWorktrees(answer)?.worktrees).toEqual([
    { path: '/home/me/app', exists: true },
    { path: '/mnt/c/trees/wt', exists: false }
  ])
  expect(parseGuestWorktrees(answer.replace('end\n', ''))).toBeNull()
  expect(parseGuestWorktrees('mount C /mnt/c\nhere /home/me/a')).toBeNull()
})
