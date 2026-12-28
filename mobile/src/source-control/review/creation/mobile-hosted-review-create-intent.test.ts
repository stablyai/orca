import { describe, expect, it, vi } from 'vitest'
import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'
import type { RpcResponse } from '../../../transport/rpc/rpc-wire-types'
import { prepareMobileHostedReviewCreateIntent } from './mobile-hosted-review-create-intent'
import { loadMobilePrCreateDraft } from './mobile-pr-create-draft'

vi.mock('expo-localization', () => ({ getLocales: () => [{ languageTag: 'en-US' }] }))

function ok(result: unknown): RpcResponse {
  return { id: 'r', ok: true, result, _meta: { runtimeId: 'rt' } }
}

// The host cut this listing at its cap, so it cannot name every change.
function cappedStatus(area: 'unstaged' | 'staged') {
  return ok({
    entries: [{ path: 'listed.ts', status: 'modified', area }],
    branch: 'feature/x',
    upstreamStatus: { hasUpstream: true, ahead: 0, behind: 0 },
    didHitLimit: true
  })
}

function createWithCappedListing(replies: RpcResponse[]) {
  const sendRequest = vi.fn<RpcClient['sendRequest']>(async (method) => {
    const reply = replies.shift()
    if (!reply) {
      throw new Error(`unexpected ${method}`)
    }
    return reply
  })
  const outcome = prepareMobileHostedReviewCreateIntent(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the flow only calls sendRequest.
    { sendRequest } as unknown as RpcClient,
    'wt-1',
    { branch: 'feature/x', title: 'feature/x', status: null, commitMessage: 'Ship it' }
  )
  return { outcome, sendRequest }
}

describe('Create PR with a capped change listing', () => {
  it('stages every change on the host, not only the listed paths', async () => {
    const { outcome, sendRequest } = createWithCappedListing([
      cappedStatus('unstaged'),
      ok({ ok: true, stagedScope: 'all' }),
      cappedStatus('staged'),
      ok({ success: true }),
      ok({ entries: [], branch: 'feature/x' }),
      ok({ provider: 'github', canCreate: true, blockedReason: null, nextAction: null })
    ])

    await expect(outcome).resolves.toMatchObject({ ok: true, committed: true })
    expect(sendRequest.mock.calls[1].slice(0, 2)).toEqual([
      'git.bulkStage',
      { worktree: 'id:wt-1', filePaths: [], scope: 'all' }
    ])
  })

  it('commits nothing when an older host ignores the scope', async () => {
    const { outcome, sendRequest } = createWithCappedListing([
      cappedStatus('unstaged'),
      ok({ ok: true }),
      cappedStatus('staged'),
      ok({ success: true })
    ])

    await expect(outcome).resolves.toEqual({ ok: false, error: 'Failed to stage changes' })
    expect(sendRequest.mock.calls.map((call) => call[0])).toEqual(['git.status', 'git.bulkStage'])
  })
})

describe('Create PR base', () => {
  it.each([
    [{ baseRef: 'refs/remotes/origin/release/1' }, 'origin/develop', 'origin/release/1'],
    [{}, 'origin/develop', 'origin/develop'],
    [{ baseRef: 'origin/feature/x' }, undefined, 'origin/main']
  ])('follows workspace %j, then project %s', async (worktree, worktreeBaseRef, expected) => {
    const sendRequest = vi.fn<RpcClient['sendRequest']>(async (method, params) => {
      switch (method) {
        case 'worktree.show':
          return ok({ worktree: { branch: 'feature/x', ...worktree } })
        case 'repo.list':
          return ok({ repos: [{ id: 'repo', path: '/repo', worktreeBaseRef }] })
        case 'hostedReview.getCreationEligibility': {
          const base = typeof params === 'object' && params && 'base' in params ? params.base : null
          return ok({ provider: 'github', canCreate: true, defaultBaseRef: base ?? 'origin/main' })
        }
        default:
          throw new Error(`unexpected ${method}`)
      }
    })

    const draft = await loadMobilePrCreateDraft(
      { sendRequest },
      'repo::/wt',
      { branch: 'feature/x', status: null },
      false
    )

    expect(draft.base).toBe(expected)
  })
})
