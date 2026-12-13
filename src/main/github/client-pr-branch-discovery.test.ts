import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ghExecFileAsync } from './git/command-runner/hosted-cli/gh-exec-file'
import type { revalidateGitHubRestJson } from './api/github-rest-revalidation'
import type { getPRByNumber } from './client/lookup/pr-number-lookup'

const github = vi.hoisted(() => ({
  cli: vi.fn<typeof ghExecFileAsync>(),
  rest: vi.fn<typeof revalidateGitHubRestJson>(),
  exact: vi.fn<typeof getPRByNumber>()
}))

vi.mock('./client/lookup/pr-lookup-rate-limit', () => ({
  assertRateLimitBudget: vi.fn()
}))
vi.mock('./git/command-runner/hosted-cli/gh-exec-file', () => ({
  ghExecFileAsync: github.cli
}))
vi.mock('./api/github-rest-revalidation', () => ({
  revalidateGitHubRestJson: github.rest
}))
vi.mock('./api/rate-limit', () => ({ noteRepositoryRateLimitSpend: vi.fn() }))
vi.mock('./client/lookup/pr-number-lookup', () => ({ getPRByNumber: github.exact }))

import { lookupPRByBranchName } from './client/lookup/pr-branch-lookup'
import type { PullRequestLookupData } from './client/lookup/pull-request-lookup-data'

const baseRepo = { owner: 'upstream', repo: 'orca', host: 'github.com' }
const inferredHeadRepo = baseRepo
const actualHeadRepo = { owner: 'contributor', repo: 'orca', host: 'github.com' }
const currentHeadOid = 'a'.repeat(40)
const otherHeadOid = 'b'.repeat(40)

function branchPR(
  owner: string,
  headRefOid: string,
  number = 17
): PullRequestLookupData {
  return {
    number,
    title: 'Branch lookup fixture',
    state: 'OPEN',
    url: `https://github.com/upstream/orca/pull/${number}`,
    statusCheckRollup: [],
    updatedAt: '2026-12-01T00:00:00Z',
    mergeable: 'UNKNOWN',
    headRefName: 'feature',
    headRefOid,
    headRepositoryOwner: { login: owner },
    headRepository: { name: 'orca' },
    isCrossRepository: true
  }
}

async function lookup() {
  return lookupPRByBranchName({
    candidates: [baseRepo],
    headRepo: inferredHeadRepo,
    headRepoInferred: true,
    branchName: 'feature',
    currentHeadOid,
    ghOptions: {},
    executionScope: 'fixture'
  })
}

describe('inferred fork branch lookup', () => {
  beforeEach(() => {
    github.cli.mockReset()
    github.rest.mockReset().mockResolvedValue('[]')
    github.exact.mockReset()
  })

  it('keeps a PR found by the current commit on its actual fork', async () => {
    const unrelated = branchPR('another-contributor', otherHeadOid, 16)
    const listed = branchPR(actualHeadRepo.owner, currentHeadOid)
    const hydrated = branchPR(actualHeadRepo.owner, currentHeadOid)
    github.cli.mockImplementation(async (args) => ({
      stdout: JSON.stringify(
        args[args.indexOf('--state') + 1] === 'open' ? [listed] : [unrelated, listed]
      ),
      stderr: ''
    }))
    github.exact.mockResolvedValue(hydrated)

    await expect(lookup()).resolves.toMatchObject({
      data: { number: 17, headRefOid: currentHeadOid },
      dataRepo: baseRepo,
      dataHeadRepo: actualHeadRepo
    })
    expect(github.exact).toHaveBeenCalledTimes(1)
  })

  it('ignores a same-name branch on a fork with a different head commit', async () => {
    const unrelated = branchPR('another-contributor', otherHeadOid)
    github.cli.mockResolvedValue({ stdout: JSON.stringify([unrelated]), stderr: '' })

    await expect(lookup()).resolves.toMatchObject({
      data: null,
      dataRepo: null,
      dataHeadRepo: null
    })
    expect(github.exact).not.toHaveBeenCalled()
  })

  it('rejects exact hydration if the selected PR moved to another head commit', async () => {
    const listed = branchPR(actualHeadRepo.owner, currentHeadOid)
    const hydrated = branchPR(actualHeadRepo.owner, otherHeadOid)
    github.cli.mockResolvedValue({ stdout: JSON.stringify([listed]), stderr: '' })
    github.exact.mockResolvedValue(hydrated)

    await expect(lookup()).resolves.toMatchObject({
      data: null,
      dataRepo: null,
      dataHeadRepo: null
    })
  })
})
