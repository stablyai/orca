import { describe, expect, it, vi } from 'vitest'
import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'
import type { RpcResponse } from '../../../transport/rpc/rpc-wire-types'
import { prepareMobileHostedReviewCreateIntent } from './mobile-hosted-review-create-intent'
import { runMobileHostedReviewCreateIntent } from './mobile-hosted-review-create-intent-runner'

vi.mock('expo-localization', () => ({ getLocales: () => [{ languageTag: 'en-US' }] }))
vi.mock('../../../transport/connection/runtime-status-probe', () => ({
  readConnectionStatusProbe: () => expect.unreachable('Unexpected connection probe')
}))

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

function prepareWithReplies(replies: RpcResponse[]) {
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

describe('Create PR after a fast-forward', () => {
  it.each(['new path', 'capped before', 'capped after', 'partial after'])(
    'requires another review before staging or committing: %s',
    async (scenario) => {
      const listed = { path: 'listed.ts', status: 'modified', area: 'unstaged' }
      const after = {
        branch: 'feature/x',
        entries:
          scenario === 'new path'
            ? [listed, { path: 'z.env', status: 'untracked', area: 'untracked' }]
            : [listed],
        didHitLimit: scenario === 'capped after',
        readError: scenario === 'partial after' ? 'fatal: index file corrupt' : undefined
      }
      const { outcome, sendRequest } = prepareWithReplies([
        ok({
          branch: 'feature/x',
          entries: [listed],
          upstreamStatus: { hasUpstream: true, ahead: 0, behind: 1 },
          didHitLimit: scenario === 'capped before'
        }),
        ok({ ok: true }),
        ok(after)
      ])

      await expect(outcome).resolves.toMatchObject({ ok: false, committed: false, status: after })
      const methods = sendRequest.mock.calls.map(([method]) => method)
      expect(methods).not.toContain('git.bulkStage')
      expect(methods).not.toContain('git.commit')
    }
  )
})

describe('Create PR with a capped change listing', () => {
  it('stages every change on the host, not only the listed paths', async () => {
    const { outcome, sendRequest } = prepareWithReplies([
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
    const { outcome, sendRequest } = prepareWithReplies([
      cappedStatus('unstaged'),
      ok({ ok: true }),
      cappedStatus('staged'),
      ok({ success: true })
    ])

    await expect(outcome).resolves.toEqual({ ok: false, error: 'Failed to stage changes' })
    expect(sendRequest.mock.calls.map((call) => call[0])).toEqual(['git.status', 'git.bulkStage'])
  })
})

describe('Create PR while generating a commit message', () => {
  it.each([
    {
      description: 'the desktop switches branches',
      refreshedStatus: ok({
        entries: [{ path: 'listed.ts', status: 'modified', area: 'staged' }],
        branch: 'feature/other'
      }),
      error: 'Branch changed while preparing the pull request.'
    },
    {
      description: 'the host cannot refresh the branch',
      refreshedStatus: {
        id: 'r',
        ok: false,
        error: { code: 'internal_error', message: 'Status unavailable' }
      } satisfies RpcResponse,
      error: 'Status unavailable'
    }
  ])('does not commit when $description', async ({ refreshedStatus, error }) => {
    const generating = Promise.withResolvers<void>()
    const message = Promise.withResolvers<RpcResponse>()
    let status = ok({
      entries: [{ path: 'listed.ts', status: 'modified', area: 'staged' }],
      branch: 'feature/x'
    })
    const sendRequest = vi.fn<RpcClient['sendRequest']>(async (method) => {
      switch (method) {
        case 'git.status':
          return status
        case 'git.generateCommitMessage':
          generating.resolve()
          return message.promise
        case 'git.commit':
          return ok({ success: true })
        default:
          throw new Error(`unexpected ${method}`)
      }
    })
    const outcome = runMobileHostedReviewCreateIntent(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the flow only calls sendRequest.
      { sendRequest } as unknown as RpcClient,
      'wt-1',
      { branch: 'feature/x', title: 'feature/x', status: null }
    )
    await generating.promise
    status = refreshedStatus
    message.resolve(ok({ success: true, message: 'Ship it' }))

    await expect(outcome).resolves.toMatchObject({ ok: false, committed: false, error })
    expect(sendRequest.mock.calls.map((call) => call[0])).not.toContain('git.commit')
    expect(sendRequest.mock.calls.map((call) => call[0])).not.toContain('hostedReview.create')
  })
})

describe('Create PR on a branch rebased since it was pushed', () => {
  it('commits and pushes nothing until confirmed, then replaces only the remote commit it asked about', async () => {
    let entries = [{ path: 'listed.ts', status: 'modified', area: 'staged' }]
    let upstream = { upstreamName: 'origin/feature/x', upstreamOid: 'seen-tip' }
    const sendRequest = vi.fn<RpcClient['sendRequest']>(async (method) => {
      switch (method) {
        case 'git.status':
          return ok({
            entries,
            branch: 'feature/x',
            upstreamStatus: {
              hasUpstream: true,
              ...upstream,
              ahead: 2,
              behind: 2,
              behindCommitsArePatchEquivalent: true
            }
          })
        case 'git.commit':
          entries = []
          return ok({ success: true })
        case 'hostedReview.getCreationEligibility':
          return ok({ provider: 'github', canCreate: false, blockedReason: 'needs_sync' })
        case 'git.push':
          throw new Error('stop here')
        default:
          throw new Error(`unexpected ${method}`)
      }
    })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the flow only calls sendRequest.
    const client = { sendRequest } as unknown as RpcClient
    const input = { branch: 'feature/x', title: 'feature/x', commitMessage: 'Ship it' }
    const asked = await runMobileHostedReviewCreateIntent(client, 'wt-1', {
      ...input,
      status: null
    })

    expect(asked).toMatchObject({ ok: false, needsForcePush: true })
    expect(sendRequest.mock.calls.map((call) => call[0])).toEqual(['git.status'])

    const confirmed = { ...input, status: asked.status ?? null, forcePushConfirmed: true }
    upstream = { upstreamName: 'backup/feature/x', upstreamOid: 'other-tip' }
    await expect(
      runMobileHostedReviewCreateIntent(client, 'wt-1', confirmed)
    ).resolves.toMatchObject({ ok: false, needsForcePush: true })
    expect(entries).toHaveLength(1)

    upstream = { upstreamName: 'origin/feature/x', upstreamOid: 'new-tip' }
    await runMobileHostedReviewCreateIntent(client, 'wt-1', confirmed)
    expect(sendRequest.mock.calls.find((call) => call[0] === 'git.push')?.[1]).toEqual({
      worktree: 'id:wt-1',
      forceWithLease: true,
      pushLease: { upstreamName: 'origin/feature/x', upstreamOid: 'seen-tip' }
    })
  })
})
