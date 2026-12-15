import { afterEach, expect, it, vi } from 'vitest'
import type { Repo } from '../../../../../shared/repository/repo-types'
import { gitLabApiFor } from '../../repository-gitlab/gitlab-owner-api'
import { clearRuntimeCompatibilityCache } from '../../rpc/compatibility/runtime-compatibility-cache'
import { createCompatibleRuntimeStatusResponse } from '../../rpc/testing/runtime-compatibility-test-fixture'
import {
  markGitHubHostedReviewDraft,
  readHostedReviewProperties
} from './hosted-review-properties-client'

afterEach(() => {
  vi.unstubAllGlobals()
  clearRuntimeCompatibilityCache()
})

it('refuses older servers and reprobes the capability after an in-place upgrade', async () => {
  const repo: Repo = {
    id: 'registered-fork',
    executionHostId: 'runtime:paired',
    path: '/mirrored/path',
    displayName: 'Repo',
    badgeColor: '#000',
    addedAt: 0
  }
  const older = createCompatibleRuntimeStatusResponse('old-runtime')
  older.result.capabilities = []
  const upgraded = createCompatibleRuntimeStatusResponse('updated-runtime')
  let status = older
  const remoteCall = vi.fn(async ({ method }: { method: string }) =>
    method === 'status.get' ? status : { id: method, ok: true, result: { ok: true } }
  )
  vi.stubGlobal('window', {
    api: { runtimeEnvironments: { call: remoteCall } }
  })
  const target = {
    provider: 'github' as const,
    number: 7,
    prRepo: { host: 'github.com', owner: 'base', repo: 'app' }
  }
  await expect(readHostedReviewProperties(repo, target)).rejects.toThrow(
    'requires a newer Orca server'
  )
  expect(remoteCall).toHaveBeenLastCalledWith(
    expect.objectContaining({ method: 'status.get', background: true, wake: false })
  )
  await expect(markGitHubHostedReviewDraft(repo, target)).rejects.toThrow(
    'requires a newer Orca server'
  )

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
  expect(remoteCall.mock.calls.map(([request]) => request.method)).toEqual([
    'status.get',
    'status.get',
    'status.get'
  ])

  status = upgraded
  await expect(markGitHubHostedReviewDraft(repo, target)).resolves.toEqual({ ok: true })
  expect(remoteCall.mock.calls.slice(3).map(([request]) => request.method)).toEqual([
    'status.get',
    'github.markPRDraft'
  ])
  expect(remoteCall).toHaveBeenLastCalledWith(
    expect.objectContaining({
      method: 'github.markPRDraft',
      expectedEnvironmentRuntimeId: 'updated-runtime',
      params: { repo: 'id:registered-fork', prNumber: 7, prRepo: target.prRepo }
    })
  )
})
