import { describe, expect, it } from 'vitest'
import { resolveSourceControlNextStep } from '../../../../../src/shared/source-control/decisions/source-control-next-step-decision'
import type { GitLabWorkItemDetails } from '../../../../../src/shared/gitlab/gitlab-types'
import { fetchWorktreeGitHubPRLink } from '../creation/mobile-pr-link'
import { fetchHostedReviewForBranch, fetchPRForBranch } from '../github-operations/github-pr-rpc'
import { prCheckKey } from './checks/pr-checks-presentation'
import { gitlabDetailsToSidebarDetails } from './mobile-gitlab-mr-adapter'
import { detectMobileHostedReviewProvider } from './mobile-gitlab-mr-rpc'
import { classifyPrSidebarFailure, loadPrBranchReview } from './mobile-pr-sidebar-state'
import type { RpcResponse } from '../../../transport/rpc/rpc-wire-types'
import type { UnvalidatedRpcRequestPort } from '../../../transport/rpc/unvalidated-rpc-request-port'

type MockReply =
  | { ok: true; result: unknown }
  | { ok: false; error: { code: string; message: string } }

function mockClient(
  handler: (method: string, params: unknown) => Promise<MockReply>
): UnvalidatedRpcRequestPort {
  return {
    sendRequest: async (method, params): Promise<RpcResponse> => ({
      id: '1',
      ...(await handler(method, params))
    })
  }
}

describe('detectMobileHostedReviewProvider', () => {
  it('returns the detected provider from hostedReview.detectProvider', async () => {
    const client = mockClient(async (method) => {
      if (method === 'hostedReview.detectProvider') {
        return { ok: true, result: 'gitlab' }
      }
      throw new Error(`unexpected ${method}`)
    })
    expect(await detectMobileHostedReviewProvider(client, 'repo-1::/tmp/wt')).toEqual({
      ok: true,
      result: 'gitlab'
    })
  })

  it('falls back to hostedReview.getCreationEligibility on older hosts for self-managed GitLab', async () => {
    const client = mockClient(async (method) => {
      if (method === 'hostedReview.detectProvider') {
        return {
          ok: false,
          error: { code: 'method_not_found', message: 'Method not available to mobile clients' }
        }
      }
      if (method === 'hostedReview.getCreationEligibility') {
        return {
          ok: true,
          result: {
            provider: 'gitlab',
            review: null,
            canCreate: false,
            blockedReason: 'detached_head',
            nextAction: null,
            reviewLookupOutcome: 'not_found'
          }
        }
      }
      throw new Error(`unexpected ${method}`)
    })
    expect(await detectMobileHostedReviewProvider(client, 'repo-1::/tmp/wt')).toEqual({
      ok: true,
      result: 'gitlab'
    })
  })

  it('preserves real host errors instead of degrading them to unsupported', async () => {
    const client = mockClient(async () => ({
      ok: false,
      error: { code: 'internal_error', message: 'SSH host unreachable' }
    }))
    expect(await detectMobileHostedReviewProvider(client, 'repo-1::/tmp/wt')).toEqual({
      ok: false,
      error: 'SSH host unreachable'
    })
  })
})

describe('GitLab MR branch review loading and sidebar adaptation', () => {
  it('loads a self-managed GitLab MR using persisted linkedGitLabMR and preserves projectRef', async () => {
    const calls: { method: string; params: unknown }[] = []
    const client = mockClient(async (method, params) => {
      calls.push({ method, params })
      if (method === 'worktree.show') {
        return { ok: true, result: { worktree: { linkedGitLabMR: 42 } } }
      }
      if (method === 'hostedReview.forBranch') {
        return {
          ok: true,
          result: {
            provider: 'gitlab',
            number: 42,
            title: 'Fix runner cache',
            state: 'open',
            url: 'https://gitlab.internal.corp/team/sub/app/-/merge_requests/42',
            status: 'failure',
            updatedAt: '2026-12-09T00:00:00Z',
            mergeable: 'UNKNOWN',
            mergeStateStatus: 'not_approved',
            headSha: 'abc123',
            baseRefName: 'main',
            gitlabProject: { host: 'gitlab.internal.corp', path: 'team/sub/app' }
          }
        }
      }
      throw new Error(`unexpected ${method}`)
    })
    const review = await loadPrBranchReview(
      {
        fetchForBranch: (wt, args) => fetchHostedReviewForBranch(client, wt, args),
        fetchWorktreeGitHubPRLink: (wt) => fetchWorktreeGitHubPRLink(client, wt),
        clearWorktreeReviewLink: async () => {},
        fetchPRForBranch: (wt, args) => fetchPRForBranch(client, wt, args)
      },
      {
        worktreeId: 'repo-1::/tmp/wt',
        branch: 'feat/runner',
        provider: 'gitlab',
        headSha: 'abc123'
      }
    )
    expect(calls.map((c) => c.method)).toEqual(['worktree.show', 'hostedReview.forBranch'])
    expect(calls[1]?.params).toMatchObject({ linkedGitLabMR: 42, branch: 'feat/runner' })
    expect(review).toMatchObject({
      kind: 'found',
      provider: 'gitlab',
      linkedPRNumber: 42,
      gitlabProject: { host: 'gitlab.internal.corp', path: 'team/sub/app' },
      pr: { number: 42, baseRefName: 'main', mergeStateStatus: 'not_approved' }
    })
    expect(classifyPrSidebarFailure('Run glab auth login to authenticate')).toBe('blocked')
  })

  it('adapts pipeline jobs, strips threadId from non-resolvable comments, and keys GitLab jobs by id', () => {
    const raw: GitLabWorkItemDetails = {
      item: {
        id: 'mr-42',
        type: 'mr',
        number: 42,
        title: 'Fix runner cache',
        state: 'opened',
        url: 'https://gitlab.internal.corp/team/sub/app/-/merge_requests/42',
        labels: [],
        updatedAt: '2026-12-09T00:00:00Z',
        author: 'alice',
        branchName: 'feat/runner',
        baseRefName: 'main',
        projectRef: { host: 'gitlab.internal.corp', path: 'team/sub/app' }
      },
      body: 'Details',
      comments: [
        {
          id: 7,
          author: 'bob',
          authorAvatarUrl: '',
          body: 'Please handle null',
          createdAt: '2026-12-09T00:00:00Z',
          url: 'https://gitlab.internal.corp/team/sub/app/-/merge_requests/42#note_7',
          path: 'src/cache.ts',
          line: 12,
          threadId: 'disc-1',
          isResolved: false
        },
        {
          id: 8,
          author: 'dave',
          authorAvatarUrl: '',
          body: 'Looks good overall',
          createdAt: '2026-12-09T00:01:00Z',
          url: '',
          threadId: 'plain-disc'
        }
      ],
      headSha: 'abc123',
      pipeline: { id: 99, status: 'failed', checkStatus: 'failure', webUrl: null },
      pipelineJobs: [
        {
          id: 501,
          name: 'unit-tests',
          stage: 'test',
          status: 'failed',
          allowFailure: false,
          webUrl: 'https://gitlab.internal.corp/team/sub/app/-/jobs/501',
          duration: 12,
          projectRef: { host: 'gitlab.internal.corp', path: 'team/sub/app' }
        }
      ],
      reviewers: [{ id: 2, username: 'carol', name: 'Carol', avatarUrl: '' }],
      approvalState: { approvalsRequired: 1, approvalsLeft: 1, approvedBy: [], rules: [] }
    }
    const { details, checks } = gitlabDetailsToSidebarDetails(raw, 'abc123')
    expect(details.comments[0]?.threadId).toBe('disc-1')
    expect(details.comments[1]?.threadId).toBeUndefined()
    expect(checks).toHaveLength(1)
    expect(prCheckKey(checks[0]!)).toBe('gitlab-job:501')
    expect(checks[0]).toMatchObject({
      name: 'test: unit-tests',
      conclusion: 'failure',
      gitlabJobId: 501,
      gitlabJobProjectRef: { host: 'gitlab.internal.corp', path: 'team/sub/app' }
    })
  })

  it('resolves GitLab next-step decisions for conflicts, failed jobs, blockers, and mergeable MRs', () => {
    const base = {
      local: {
        kind: 'commit' as const,
        labelIntent: 'commit' as const,
        titleIntent: 'commit_staged_changes' as const,
        disabled: true,
        loading: false
      },
      conflictOperation: null,
      hasUnresolvedConflicts: false,
      hasChangesToCommit: false,
      reviewCreation: 'unavailable' as const
    }
    expect(
      resolveSourceControlNextStep({
        ...base,
        review: {
          kind: 'gitlab',
          review: { state: 'open', status: 'success', mergeable: 'CONFLICTING' },
          failedChecks: 0,
          pendingChecks: 0
        }
      })
    ).toEqual({ kind: 'resolve_conflicts', scope: 'review' })
    expect(
      resolveSourceControlNextStep({
        ...base,
        review: {
          kind: 'gitlab',
          review: { state: 'open', status: 'failure', mergeable: 'MERGEABLE' },
          failedChecks: 2,
          pendingChecks: 0
        }
      })
    ).toEqual({ kind: 'fix_checks', failedChecks: 2 })
    expect(
      resolveSourceControlNextStep({
        ...base,
        review: {
          kind: 'gitlab',
          review: {
            state: 'open',
            status: 'success',
            mergeable: 'UNKNOWN',
            mergeStateStatus: 'discussions_not_resolved'
          },
          failedChecks: 0,
          pendingChecks: 0
        }
      })
    ).toEqual({ kind: 'merge_blocked', mergeState: 'unresolved_threads' })
    expect(
      resolveSourceControlNextStep({
        ...base,
        review: {
          kind: 'gitlab',
          review: { state: 'open', status: 'success', mergeable: 'MERGEABLE' },
          failedChecks: 0,
          pendingChecks: 0
        }
      })
    ).toEqual({ kind: 'merge' })
  })
})
