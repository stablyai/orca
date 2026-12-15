import { afterEach, expect, it, vi } from 'vitest'
import type { Repo } from '../../../../../shared/repository/repo-types'
import { gitLabApiFor } from '../../repository-gitlab/gitlab-owner-api'
import { clearRuntimeCompatibilityCache } from '../../rpc/compatibility/runtime-compatibility-cache'
import { createCompatibleRuntimeStatusResponse } from '../../rpc/testing/runtime-compatibility-test-fixture'
import { markGitHubHostedReviewDraft } from './hosted-review-properties-client'

afterEach(() => {
  vi.unstubAllGlobals()
  clearRuntimeCompatibilityCache()
})

it('sends no draft writes to older hosts that lack the capabilities', async () => {
  const repo: Repo = {
    id: 'registered-fork',
    executionHostId: 'runtime:paired',
    path: '/mirrored/path',
    displayName: 'Repo',
    badgeColor: '#000',
    addedAt: 0
  }
  const status = createCompatibleRuntimeStatusResponse()
  status.result.capabilities = []
  const sent: string[] = []
  const recordCall = async ({ method }: { method: string }) => {
    sent.push(method)
    return status
  }
  vi.stubGlobal('window', {
    api: { runtimeEnvironments: { call: recordCall }, runtime: { call: recordCall } }
  })
  await expect(
    markGitHubHostedReviewDraft(repo, {
      provider: 'github',
      number: 7,
      prRepo: { host: 'github.com', owner: 'base', repo: 'app' }
    })
  ).rejects.toThrow('requires a newer Orca server')
  expect(sent).toEqual(['status.get'])

  const gitlab = gitLabApiFor({
    repoPath: repo.path,
    repoId: repo.id,
    repoOwnerExecutionHostId: 'runtime:paired'
  })
  await expect(
    gitlab.updateMR({
      repoPath: '/mirrored/path',
      iid: 7,
      updates: { draft: true },
      projectRef: { host: 'gitlab.example', path: 'base/app' }
    })
  ).resolves.toMatchObject({
    ok: false,
    error: expect.stringContaining('requires a newer Orca server')
  })
  expect(sent.every((method) => method === 'status.get')).toBe(true)
})
