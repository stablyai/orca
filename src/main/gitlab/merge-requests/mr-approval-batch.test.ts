import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { HostedReviewInfo } from '#shared/source-control/hosted-review/hosted-review-contracts'

const { glabExecFileAsyncMock } = vi.hoisted(() => ({ glabExecFileAsyncMock: vi.fn() }))

vi.mock('../../git/command-runner/hosted-cli/glab-exec-file', () => ({
  glabExecFileAsync: glabExecFileAsyncMock
}))

vi.mock('../projects/glab-host-trust', () => ({
  resolveAuthorizedGlabProjectRef: async (_repoPath: string, projectRef: unknown) => projectRef
}))

import { rereadGitLabApprovals, withCachedGitLabApproval } from './mr-approval-batch'

const project = { host: 'git.internal', path: 'g/p' }

function attach(
  repoPath: string,
  number: number,
  gitlabProject = project,
  connectionId: string | null = null,
  wslDistro?: string
): Promise<HostedReviewInfo> {
  return withCachedGitLabApproval(
    {
      provider: 'gitlab',
      number,
      title: `MR ${number}`,
      state: 'open',
      url: `https://git.internal/g/p/-/merge_requests/${number}`,
      status: 'success',
      updatedAt: '2026-10-30T00:00:00Z',
      mergeable: 'UNKNOWN',
      gitlabProject
    },
    repoPath,
    connectionId,
    wslDistro ? { localGitExecOptions: { wslDistro } } : {}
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
    void attach('/parse', 4)
    void attach('/parse', 9)
    rereadGitLabApprovals('/parse', null, project, {})

    expect((await attach('/parse', 4)).approval).toEqual({
      approvalsRequired: 2,
      approvalsLeft: 1,
      approvedCount: 1,
      userCanApprove: false,
      userHasApproved: true
    })
    expect((await attach('/parse', 9)).approval).toBeUndefined()
  })

  it('ignores a read that started before the approval was written', async () => {
    let finishOldRead: (value: { stdout: string }) => void = () => {}
    glabExecFileAsyncMock
      .mockReturnValueOnce(new Promise((resolve) => (finishOldRead = resolve)))
      .mockResolvedValueOnce(response(approvedByMe))
    await attach('/race', 4)
    await vi.waitFor(() => expect(glabExecFileAsyncMock).toHaveBeenCalledTimes(1))
    rereadGitLabApprovals('/race', null, project, {})
    expect((await attach('/race', 4)).approval?.userHasApproved).toBe(true)

    finishOldRead(response(awaitingMe))
    await new Promise((resolve) => setImmediate(resolve))
    expect((await attach('/race', 4)).approval?.userHasApproved).toBe(true)
  })

  it("reads from the review's host, not the one the checkout points at", async () => {
    glabExecFileAsyncMock.mockResolvedValue(response(awaitingMe))
    void attach('/host', 4)
    rereadGitLabApprovals('/host', null, project, {})
    await attach('/host', 4)

    expect(glabExecFileAsyncMock.mock.lastCall?.[0]).toEqual(
      expect.arrayContaining(['--hostname', 'git.internal'])
    )
  })

  it('drops the previous approval when the next read fails', async () => {
    glabExecFileAsyncMock.mockResolvedValue(response(awaitingMe))
    void attach('/failure', 4)
    rereadGitLabApprovals('/failure', null, project, {})
    expect((await attach('/failure', 4)).approval?.userCanApprove).toBe(true)

    glabExecFileAsyncMock.mockRejectedValue(new Error('HTTP 502'))
    rereadGitLabApprovals('/failure', null, project, {})
    expect((await attach('/failure', 4)).approval).toBeUndefined()
  })

  it("never shows one project's approval on the same MR number in another", async () => {
    glabExecFileAsyncMock.mockResolvedValue(response(awaitingMe))
    void attach('/moved', 4)
    rereadGitLabApprovals('/moved', null, project, {})
    expect((await attach('/moved', 4)).approval?.userCanApprove).toBe(true)

    expect(
      (await attach('/moved', 4, { host: 'git.internal', path: 'g/other' })).approval
    ).toBeUndefined()
  })

  it('does not wait for the same path on another connection', async () => {
    glabExecFileAsyncMock.mockReturnValueOnce(new Promise(() => {}))
    void attach('/shared', 4, project, 'ssh-1')
    glabExecFileAsyncMock.mockResolvedValue(response(approvedByMe))
    void attach('/shared', 4)
    rereadGitLabApprovals('/shared', null, project, {})

    expect((await attach('/shared', 4)).approval?.userHasApproved).toBe(true)
  })
  it("never shows one WSL distro's approval under another", async () => {
    glabExecFileAsyncMock.mockResolvedValue(response(awaitingMe))
    void attach('/distro', 4, project, null, 'Ubuntu')
    rereadGitLabApprovals('/distro', null, project, { wslDistro: 'Ubuntu' })
    expect((await attach('/distro', 4, project, null, 'Ubuntu')).approval?.userCanApprove).toBe(
      true
    )

    expect((await attach('/distro', 4, project, null, 'Debian')).approval).toBeUndefined()
  })
})
