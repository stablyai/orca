import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { HostedReviewInfo } from '../../../shared/source-control/hosted-review/hosted-review-contracts'

const { glabExecFileAsyncMock } = vi.hoisted(() => ({ glabExecFileAsyncMock: vi.fn() }))

vi.mock('../../git/command-runner/hosted-cli/glab-exec-file', () => ({
  glabExecFileAsync: glabExecFileAsyncMock
}))
vi.mock('../projects/gitlab-project-slug', () => ({
  getProjectSlug: async () => ({ host: 'git.internal', path: 'g/p' })
}))

import { refreshGitLabApprovals, withCachedGitLabApproval } from './mr-approval-batch'

function attach(repoPath: string, number: number): HostedReviewInfo {
  return withCachedGitLabApproval(
    {
      provider: 'gitlab',
      number,
      title: `MR ${number}`,
      state: 'open',
      url: `https://git.internal/g/p/-/merge_requests/${number}`,
      status: 'success',
      updatedAt: '2026-10-30T00:00:00Z',
      mergeable: 'UNKNOWN'
    },
    repoPath,
    null,
    {}
  )
}

function response(...nodes: unknown[]): { stdout: string } {
  return {
    stdout: JSON.stringify({
      data: { currentUser: { id: 'gid://gitlab/User/3' }, project: { mergeRequests: { nodes } } }
    })
  }
}

const awaitingMe = {
  iid: '4',
  approvalsRequired: 1,
  approvalsLeft: 1,
  approvedBy: { nodes: [] },
  userPermissions: { canApprove: true }
}
const approvedByMe = {
  iid: '4',
  approvalsRequired: 2,
  approvalsLeft: 1,
  approvedBy: { nodes: [{ id: 'gid://gitlab/User/3' }] },
  userPermissions: { canApprove: false }
}

describe('GitLab approval batch', () => {
  beforeEach(() => {
    glabExecFileAsyncMock.mockReset()
  })

  it('parses approvals and never infers permission from a missing field', async () => {
    glabExecFileAsyncMock.mockResolvedValue(
      response(approvedByMe, { ...awaitingMe, iid: '9', userPermissions: null })
    )
    attach('/parse', 4)
    attach('/parse', 9)
    await refreshGitLabApprovals('/parse')

    expect(attach('/parse', 4).approval).toEqual({
      approvalsRequired: 2,
      approvalsLeft: 1,
      approvedCount: 1,
      userCanApprove: false,
      userHasApproved: true
    })
    expect(attach('/parse', 9).approval).toBeUndefined()
  })

  it('replaces a read that started before the approval was written', async () => {
    let finishOldRead: (value: { stdout: string }) => void = () => {}
    glabExecFileAsyncMock
      .mockReturnValueOnce(new Promise((resolve) => (finishOldRead = resolve)))
      .mockResolvedValueOnce(response(approvedByMe))
    attach('/race', 4)
    const refreshed = refreshGitLabApprovals('/race')
    finishOldRead(response(awaitingMe))
    await refreshed

    expect(attach('/race', 4).approval?.userHasApproved).toBe(true)
  })

  it('drops the previous approval when the next read fails', async () => {
    glabExecFileAsyncMock.mockResolvedValue(response(awaitingMe))
    attach('/failure', 4)
    await refreshGitLabApprovals('/failure')
    expect(attach('/failure', 4).approval?.userCanApprove).toBe(true)

    glabExecFileAsyncMock.mockRejectedValue(new Error('HTTP 502'))
    await refreshGitLabApprovals('/failure')
    expect(attach('/failure', 4).approval).toBeUndefined()
  })
})
