import { describe, expect, it, vi } from 'vitest'
import type { GitPushTarget } from '../../../../src/shared/worktree/types'
import { sendMobileGitRequest } from './mobile-git-remote-request'

const forkTarget: GitPushTarget = {
  remoteName: 'contributor-repo',
  branchName: 'fix-typo',
  remoteUrl: 'https://github.com/contributor/repo.git'
}

function ports(pushTarget: GitPushTarget | null | Error) {
  const send = vi.fn(async (_method: string, params: Record<string, unknown>) => params)
  const readPushTarget = vi.fn(async () => {
    if (pushTarget instanceof Error) {
      throw pushTarget
    }
    return pushTarget
  })
  return { send, readPushTarget }
}

describe('sendMobileGitRequest', () => {
  it.each(['git.push', 'git.pull', 'git.fetch', 'git.fastForward', 'git.upstreamStatus'])(
    'sends the workspace push target with %s, as desktop does',
    async (method) => {
      const p = ports(forkTarget)

      const sent = await sendMobileGitRequest(p, 'repo-1::wt', method)

      expect(sent).toEqual({ worktree: 'id:repo-1::wt', pushTarget: forkTarget })
    }
  )

  it('keeps the action params next to the push target', async () => {
    const p = ports(forkTarget)

    const sent = await sendMobileGitRequest(p, 'repo-1::wt', 'git.push', { forceWithLease: true })

    expect(sent).toEqual({
      worktree: 'id:repo-1::wt',
      forceWithLease: true,
      pushTarget: forkTarget
    })
  })

  it('sends no push target for a workspace without one', async () => {
    const p = ports(null)

    const sent = await sendMobileGitRequest(p, 'repo-1::wt', 'git.push', { publish: true })

    expect(sent).toEqual({ worktree: 'id:repo-1::wt', publish: true })
  })

  it('sends the request as before when the push target cannot be read', async () => {
    const p = ports(new Error('host busy'))

    const sent = await sendMobileGitRequest(p, 'repo-1::wt', 'git.pull')

    expect(sent).toEqual({ worktree: 'id:repo-1::wt' })
  })

  it('does not look up the push target for local git requests', async () => {
    const p = ports(forkTarget)

    const sent = await sendMobileGitRequest(p, 'repo-1::wt', 'git.commit', { message: 'm' })

    expect(sent).toEqual({ worktree: 'id:repo-1::wt', message: 'm' })
    expect(p.readPushTarget).not.toHaveBeenCalled()
  })
})
