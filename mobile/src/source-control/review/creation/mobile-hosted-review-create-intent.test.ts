import { describe, expect, it, vi } from 'vitest'
import { createFakeRpcClient } from '../../../mobile-web-shell/test-support/bridge-host-test-fakes'
import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'
import type { RpcResponse } from '../../../transport/rpc/rpc-wire-types'
import type { MobileGitStatusHostPayload } from '../../git/git-status-reply-schema'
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

function prepareWithReplies(replies: RpcResponse[], confirmedStatus?: MobileGitStatusHostPayload) {
  const sendRequest = vi.fn<RpcClient['sendRequest']>(async (method) => {
    const reply = replies.shift()
    if (!reply) {
      throw new Error(`unexpected ${method}`)
    }
    return reply
  })
  const outcome = prepareMobileHostedReviewCreateIntent(
    { ...createFakeRpcClient(), sendRequest },
    'wt-1',
    {
      branch: 'feature/x',
      title: 'feature/x',
      status: confirmedStatus ?? null,
      forcePushConfirmed: confirmedStatus !== undefined,
      commitMessage: 'Ship it'
    }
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
      { ...createFakeRpcClient(), sendRequest },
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
  const pushOnly = {
    branch: 'feature/x',
    entries: [],
    upstreamStatus: {
      hasUpstream: true,
      upstreamName: 'origin/feature/x',
      upstreamOid: '8c725a6f43e12d9138fc2a0b7e534cc9fc716e24',
      ahead: 2,
      behind: 2,
      behindCommitsArePatchEquivalent: true
    }
  }
  const newlyStaged = [{ path: 'new.ts', status: 'modified', area: 'staged' }]

  function expectNoGitWrites(methods: string[]) {
    expect(methods).not.toContain('git.stage')
    expect(methods).not.toContain('git.bulkStage')
    expect(methods).not.toContain('git.commit')
    expect(methods).not.toContain('git.push')
    expect(methods).not.toContain('git.fastForward')
  }

  it('asks again when the desktop stages changes after a push-only confirmation', async () => {
    const refreshed = { ...pushOnly, entries: newlyStaged }
    const { outcome, sendRequest } = prepareWithReplies([ok(refreshed)], pushOnly)

    await expect(outcome).resolves.toMatchObject({
      ok: false,
      needsForcePush: true,
      status: refreshed
    })
    expectNoGitWrites(sendRequest.mock.calls.map(([method]) => method))
  })

  it.each([
    {
      reason: 'a partial read',
      refreshed: { ...pushOnly, entries: newlyStaged, readError: 'index unreadable' }
    },
    { reason: 'an empty capped listing', refreshed: { ...pushOnly, didHitLimit: true } },
    {
      reason: 'new changes without divergence',
      refreshed: {
        ...pushOnly,
        entries: newlyStaged,
        upstreamStatus: {
          ...pushOnly.upstreamStatus,
          behind: 0,
          behindCommitsArePatchEquivalent: false
        }
      }
    }
  ])(
    'returns a retryable error for $reason after a push-only confirmation',
    async ({ refreshed }) => {
      const { outcome, sendRequest } = prepareWithReplies([ok(refreshed)], pushOnly)

      const result = await outcome
      expect(result).toMatchObject({ ok: false, error: expect.any(String), status: refreshed })
      expect(result).not.toHaveProperty('needsForcePush')
      expectNoGitWrites(sendRequest.mock.calls.map(([method]) => method))
    }
  )

  it('neither commits nor force-pushes after a rebase that may have changed the commits', async () => {
    const rebased = {
      ...pushOnly,
      entries: newlyStaged,
      upstreamStatus: { ...pushOnly.upstreamStatus, orcaRebasedUpstream: true }
    }
    const { outcome, sendRequest } = prepareWithReplies([ok(rebased)], rebased)

    const result = await outcome
    expect(result).toMatchObject({ ok: false, error: expect.any(String) })
    expect(result).not.toHaveProperty('needsForcePush')
    expectNoGitWrites(sendRequest.mock.calls.map(([method]) => method))
  })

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
    const client = { ...createFakeRpcClient(), sendRequest }
    const input = { branch: 'feature/x', title: 'feature/x', commitMessage: 'Ship it' }
    const asked = await runMobileHostedReviewCreateIntent(client, 'wt-1', {
      ...input,
      status: null
    })

    expect(asked).toMatchObject({ ok: false, needsForcePush: true })
    expectNoGitWrites(sendRequest.mock.calls.map(([method]) => method))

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
