// Guards cross-platform WSL path routing by ensuring wslDistro is forwarded to every Gitea operation.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Repo } from '#shared/repository/repo-types'

const mocks = vi.hoisted(() => ({
  listGiteaPullRequests: vi.fn(async () => null),
  getGiteaPullRequestDetails: vi.fn(async () => null),
  getGiteaPullRequestChecks: vi.fn(async () => null),
  getGiteaPullRequestFiles: vi.fn(async () => null),
  getGiteaPullRequestDiff: vi.fn(async () => null),
  mergeGiteaPullRequest: vi.fn(async () => ({ ok: true, merged: true, url: null }))
}))

vi.mock('../../../wsl/filesystem/wsl-unc-access-gate', () => ({
  guardWslUncPathAccess: async (_rootPath: string, run: () => Promise<unknown>) => run()
}))
vi.mock('../../../gitea/pull-request-list', () => ({
  listGiteaPullRequests: mocks.listGiteaPullRequests
}))
vi.mock('../../../gitea/pull-request-details', () => ({
  getGiteaPullRequestDetails: mocks.getGiteaPullRequestDetails
}))
vi.mock('../../../gitea/pull-request-checks', () => ({
  getGiteaPullRequestChecks: mocks.getGiteaPullRequestChecks
}))
vi.mock('../../../gitea/pull-request-files', () => ({
  getGiteaPullRequestFiles: mocks.getGiteaPullRequestFiles
}))
vi.mock('../../../gitea/pull-request-diff', () => ({
  getGiteaPullRequestDiff: mocks.getGiteaPullRequestDiff
}))
vi.mock('../../../gitea/pull-request-merge', () => ({
  mergeGiteaPullRequest: mocks.mergeGiteaPullRequest
}))

import { RuntimeGiteaCommands } from './runtime-gitea-commands'

const repo: Repo = {
  id: 'repo-1',
  path: '\\\\wsl.localhost\\Ubuntu\\home\\dev\\app',
  displayName: 'app',
  badgeColor: '#000000',
  addedAt: 0
}

describe('RuntimeGiteaCommands', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('forwards localGitOptions.wslDistro to all six Gitea PR operations', async () => {
    const commands = new RuntimeGiteaCommands({
      resolveRepo: async () => repo,
      getLocalGitArgs: () => [{ wslDistro: 'Ubuntu' }]
    })

    await commands.listGiteaRepoPRs('repo-1', 'open', 1, 30, null)
    await commands.getGiteaRepoPRDetails('repo-1', 7)
    await commands.getGiteaRepoPRChecks('repo-1', 7, 'abc')
    await commands.getGiteaRepoPRFiles('repo-1', 7, 'abc')
    await commands.getGiteaRepoPRDiff('repo-1', { number: 7, filePath: 'a.ts', expand: false })
    await commands.mergeGiteaRepoPR('repo-1', 7, 'squash', 'abc')

    for (const fn of Object.values(mocks)) {
      expect(fn).toHaveBeenCalledTimes(1)
      expect(fn).toHaveBeenCalledWith(
        expect.objectContaining({
          localGitOptions: { wslDistro: 'Ubuntu' }
        })
      )
    }
  })
})
