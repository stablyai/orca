import { describe, expect, it, vi } from 'vitest'
import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'
import type { RpcResponse } from '../../../transport/rpc/rpc-wire-types'
import { prepareMobileHostedReviewCreateIntent } from './mobile-hosted-review-create-intent'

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

    await expect(outcome).resolves.toMatchObject({
      ok: false,
      error: expect.stringContaining('cannot stage changes beyond the ones listed')
    })
    expect(sendRequest.mock.calls.map((call) => call[0])).toEqual(['git.status', 'git.bulkStage'])
  })
})
