import { describe, expect, it } from 'vitest'
import { branchSwitchFailure } from './branch-switch-target'

function gitFailure(stderr: string): Error {
  return Object.assign(new Error('Command failed: git switch'), { stderr })
}

describe('branchSwitchFailure', () => {
  it.each([
    "fatal: 'main' is already used by worktree at '/Users/me/o'brien-repo'\n",
    "fatal: 'main' is already checked out at '/Users/me/o'brien-repo'\n"
  ])('names the whole worktree path when it contains an apostrophe: %s', (stderr) => {
    expect(branchSwitchFailure(gitFailure(stderr), 'main').message).toBe(
      "Checked out in /Users/me/o'brien-repo. Open that workspace or switch its branch in a terminal, then try again."
    )
  })
})
