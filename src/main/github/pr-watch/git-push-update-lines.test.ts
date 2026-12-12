import { describe, expect, it } from 'vitest'
import { runsGitPush } from './git-push-update-lines'

describe('runsGitPush', () => {
  it('recognizes git push with leading git global options', () => {
    expect(runsGitPush('git -C /repo push origin feat/fix')).toBe(true)
    expect(runsGitPush('git -c push.autoSetupRemote=true push')).toBe(true)
    expect(runsGitPush('git -C push push')).toBe(true)
    expect(runsGitPush('git stash push -- $(git diff --name-only) && git push')).toBe(true)
  })

  it('rejects other subcommands and dry runs behind git global options', () => {
    expect(runsGitPush('git -C push status')).toBe(false)
    expect(runsGitPush('git -C /repo push -n')).toBe(false)
  })
})
