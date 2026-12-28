import { describe, expect, it } from 'vitest'
import { gitPushUpdates, runsGitPush } from './git-push-update-lines'
import { resolvePushRemote } from './pr-push-remote-resolution'

describe('runsGitPush', () => {
  it('recognizes git push with leading git global options', () => {
    expect(runsGitPush('git -C /repo push origin feat/fix')).toBe(true)
    expect(runsGitPush('git -c push.autoSetupRemote=true push')).toBe(true)
    expect(runsGitPush('git -C push push')).toBe(true)
    expect(runsGitPush('git stash push -- $(git diff --name-only) && git push')).toBe(true)
  })

  it('recognizes git push after shell comments containing apostrophes or separators', () => {
    expect(runsGitPush("# Don't force-push\ngit push -u origin feat")).toBe(true)
    expect(runsGitPush("# Check status; user's branch\r\ngit push origin HEAD")).toBe(true)
    expect(runsGitPush('echo foo#bar; git push origin feat')).toBe(true)
  })

  it('rejects other subcommands and dry runs behind git global options', () => {
    expect(runsGitPush('git -C push status')).toBe(false)
    expect(runsGitPush('git -C /repo push -n')).toBe(false)
  })
})

describe('gitPushUpdates', () => {
  it('keeps the exact enterprise HTTPS endpoint when replaying a push', async () => {
    const [push] = gitPushUpdates(
      'To https://git.example:8443/team/app.git\n   a1b2c3d..e4f5a6b  topic -> topic'
    )
    const target = await resolvePushRemote({ checkoutPath: '/repo', connectionId: null }, push!, {
      finishedAt: 1,
      verifyDeadlineAt: 2,
      attempts: 1
    })
    expect(target).toEqual({ host: 'git.example:8443', owner: 'team', repo: 'app' })
  })

  it('ignores new tag pushes in human and porcelain output while keeping branch pushes', () => {
    const humanOutput = [
      'To git@github.com:owner/repo.git',
      '   a1b2c3d..e4f5a6b  feat/fix -> feat/fix',
      ' * [new branch]      HEAD -> feat/new',
      ' * [new tag]         v1.0.0 -> v1.0.0',
      ' * [new reference]   refs/notes/commits -> refs/notes/commits'
    ].join('\n')

    expect(gitPushUpdates(humanOutput)).toEqual([
      {
        branch: 'feat/fix',
        newSha: 'e4f5a6b',
        remoteUrl: 'git@github.com:owner/repo.git'
      },
      {
        branch: 'feat/new',
        newSha: null,
        remoteUrl: 'git@github.com:owner/repo.git'
      }
    ])

    const porcelainOutput = [
      'To https://github.com/owner/repo.git',
      '*\trefs/heads/feat/new:refs/heads/feat/new\t[new branch]',
      '*\trefs/tags/v1.0.0:refs/tags/v1.0.0\t[new tag]',
      'Done'
    ].join('\n')

    expect(gitPushUpdates(porcelainOutput)).toEqual([
      {
        branch: 'feat/new',
        newSha: null,
        remoteUrl: 'https://github.com/owner/repo.git'
      }
    ])
  })
})
