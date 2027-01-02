import { afterEach, describe, expect, it, vi } from 'vitest'
import { RETRY_NOT_REPLAYABLE_CODE } from '#shared/orchestration/orchestration-retry-request-id'
import {
  WORKTREE_CREATE_MIN_RETENTION_MS,
  WorktreeCreateIdempotencyLedger,
  folderWorkspaceCreateDedupeOptions,
  worktreeCreateDedupeOptions
} from './worktree-create-idempotency'
import { FolderWorkspaceCreate } from '#shared/rpc-contract/workspaces/folder-workspace-params'

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

const baseParams = {
  repo: 'id:repo-1',
  repoHostId: 'local',
  name: 'feature-x',
  displayName: 'feature-x',
  baseBranch: 'main',
  setupDecision: 'skip',
  clientMutationId: '11111111-1111-4111-8111-111111111111'
}

describe('WorktreeCreateIdempotencyLedger', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('joins in-flight creates and concurrent retries (including replayOnly) so create executes once', async () => {
    const ledger = new WorktreeCreateIdempotencyLedger(60_000, 16)
    const gate = deferred<{ worktree: { id: string; name: string } }>()
    const run = vi.fn(() => gate.promise)

    const first = ledger.run(worktreeCreateDedupeOptions(baseParams), run)
    const second = ledger.run(
      worktreeCreateDedupeOptions({ ...baseParams, clientMutationReplayOnly: true }),
      run
    )
    const third = ledger.run(worktreeCreateDedupeOptions(baseParams), run)

    expect(run).toHaveBeenCalledTimes(1)
    gate.resolve({ worktree: { id: 'repo-1::/w/feature-x', name: 'feature-x' } })

    const [r1, r2, r3] = await Promise.all([first, second, third])
    expect(r1).toEqual({ worktree: { id: 'repo-1::/w/feature-x', name: 'feature-x' } })
    expect(r2).toEqual(r1)
    expect(r3).toEqual(r1)
    ledger.dispose()
  })

  it('replays a completed create within TTL, rejects expired replayOnly retries, and allows fresh creates after expiry', async () => {
    vi.useFakeTimers()
    const ledger = new WorktreeCreateIdempotencyLedger(30_000, 16)
    let count = 0
    const options = worktreeCreateDedupeOptions(baseParams)
    const replayOptions = worktreeCreateDedupeOptions({
      ...baseParams,
      clientMutationReplayOnly: true
    })

    const first = await ledger.run(options, async () => ({ id: `wt-${++count}` }))
    const replayed = await ledger.run(replayOptions, async () => ({ id: `wt-${++count}` }))
    expect(first).toEqual({ id: 'wt-1' })
    expect(replayed).toEqual({ id: 'wt-1' })
    expect(count).toBe(1)

    vi.advanceTimersByTime(30_001)
    await expect(
      ledger.run(replayOptions, async () => ({ id: `wt-${++count}` }))
    ).rejects.toMatchObject({
      code: RETRY_NOT_REPLAYABLE_CODE,
      data: {
        effectsApplied: false,
        requestId: baseParams.clientMutationId,
        reason: 'receipt_absent'
      }
    })
    expect(count).toBe(1)

    const afterExpiry = await ledger.run(options, async () => ({ id: `wt-${++count}` }))
    expect(afterExpiry).toEqual({ id: 'wt-2' })
    expect(count).toBe(2)
    ledger.dispose()
  })

  it('invalidates a folder-create receipt when its folder workspace is deleted', async () => {
    const ledger = new WorktreeCreateIdempotencyLedger()
    const params = {
      ...baseParams,
      clientMutationId: 'folder-create-receipt',
      projectGroupId: 'group-1'
    }
    await ledger.run(
      folderWorkspaceCreateDedupeOptions(params),
      async () => ({ folderWorkspace: { id: 'folder-1' } }),
      (result) => `folder:${result.folderWorkspace.id}`
    )
    ledger.forgetWorktree('folder:folder-1')
    await expect(
      ledger.run(
        folderWorkspaceCreateDedupeOptions({ ...params, clientMutationReplayOnly: true }),
        async () => ({ folderWorkspace: { id: 'duplicate' } }),
        (result) => `folder:${result.folderWorkspace.id}`
      )
    ).rejects.toMatchObject({ code: RETRY_NOT_REPLAYABLE_CODE })
    ledger.dispose()
  })

  it('drops failed creates immediately (async rejection and sync throw) so retries run fresh', async () => {
    const ledger = new WorktreeCreateIdempotencyLedger(60_000, 16)
    const options = worktreeCreateDedupeOptions(baseParams)

    await expect(
      ledger.run(options, async () => {
        throw new Error('git worktree add failed')
      })
    ).rejects.toThrow('git worktree add failed')
    expect(ledger.size).toBe(0)

    await expect(
      ledger.run(options, () => {
        throw new Error('sync precheck failure')
      })
    ).rejects.toThrow('sync precheck failure')
    expect(ledger.size).toBe(0)

    const recovered = await ledger.run(options, async () => ({ id: 'wt-recovered' }))
    expect(recovered).toEqual({ id: 'wt-recovered' })
    ledger.dispose()
  })

  it('rejects reusing a mutation key with different target repo, host, or worktree params', async () => {
    const ledger = new WorktreeCreateIdempotencyLedger(60_000, 16)
    const gate = deferred<{ id: string }>()
    const run = vi.fn(() => gate.promise)

    const first = ledger.run(worktreeCreateDedupeOptions(baseParams), run)

    // Mismatch while in flight
    await expect(
      ledger.run(worktreeCreateDedupeOptions({ ...baseParams, name: 'other-name' }), run)
    ).rejects.toMatchObject({
      code: 'request_mismatch',
      data: { effectsApplied: false, requestId: baseParams.clientMutationId }
    })

    gate.resolve({ id: 'wt-1' })
    expect(await first).toEqual({ id: 'wt-1' })

    // Mismatch while settled (different repo, different repoHostId, or different explicit parent)
    await expect(
      ledger.run(worktreeCreateDedupeOptions({ ...baseParams, repo: 'id:repo-2' }), run)
    ).rejects.toMatchObject({
      code: 'request_mismatch',
      data: { effectsApplied: false }
    })
    await expect(
      ledger.run(worktreeCreateDedupeOptions({ ...baseParams, repoHostId: 'ssh:box-1' }), run)
    ).rejects.toMatchObject({
      code: 'request_mismatch',
      data: { effectsApplied: false }
    })
    await expect(
      ledger.run(
        worktreeCreateDedupeOptions({ ...baseParams, parentWorktree: 'id:repo-1::/other' }),
        run
      )
    ).rejects.toMatchObject({
      code: 'request_mismatch',
      data: { effectsApplied: false }
    })
    expect(run).toHaveBeenCalledTimes(1)
    ledger.dispose()
  })

  it('answers a retry with another manual order from the first create until its workspace is removed', async () => {
    const ledger = new WorktreeCreateIdempotencyLedger(60_000, 16)
    let count = 0
    const create = (manualOrder: number) =>
      ledger.run(
        worktreeCreateDedupeOptions({ ...baseParams, manualOrder }),
        async () => ({ id: `wt-${++count}` }),
        ({ id }) => id
      )

    expect(await create(1_000)).toEqual({ id: 'wt-1' })
    ledger.forgetWorktree('wt-other')
    expect(await create(9_000)).toEqual({ id: 'wt-1' })

    ledger.forgetWorktree('wt-1')
    expect(await create(10_000)).toEqual({ id: 'wt-2' })
    ledger.dispose()
  })

  it('keeps a pending worktree create when an older worktree with the same path-based id is removed', async () => {
    const ledger = new WorktreeCreateIdempotencyLedger(60_000, 16)
    const gate = deferred<{ id: string }>()
    const run = vi.fn(() => gate.promise)
    const create = () => ledger.run(worktreeCreateDedupeOptions(baseParams), run, ({ id }) => id)

    const first = create()
    ledger.forgetWorktree('repo-1::/w/feature-x')
    gate.resolve({ id: 'repo-1::/w/feature-x' })
    await first
    expect(await create()).toEqual({ id: 'repo-1::/w/feature-x' })
    expect(run).toHaveBeenCalledTimes(1)
    ledger.dispose()
  })

  it('isolates mutation keys across paired devices and local callers', async () => {
    const ledger = new WorktreeCreateIdempotencyLedger(60_000, 16)
    const localResult = await ledger.run(
      worktreeCreateDedupeOptions(baseParams, undefined),
      async () => ({ owner: 'local' })
    )
    const deviceResult = await ledger.run(
      worktreeCreateDedupeOptions({ ...baseParams, name: 'device-branch' }, 'device-a'),
      async () => ({ owner: 'device-a' })
    )

    expect(localResult).toEqual({ owner: 'local' })
    expect(deviceResult).toEqual({ owner: 'device-a' })
    ledger.dispose()
  })

  it('evicts oldest settled entries past the retention floor, never evicts in-flight entries, and refuses evicted replayOnly retries', async () => {
    vi.useFakeTimers()
    const ledger = new WorktreeCreateIdempotencyLedger(120_000, 2, WORKTREE_CREATE_MIN_RETENTION_MS)
    const inflightGate = deferred<{ id: string }>()

    const inflight = ledger.run(
      worktreeCreateDedupeOptions({ ...baseParams, clientMutationId: 'k-inflight' }),
      () => inflightGate.promise
    )
    await ledger.run(
      worktreeCreateDedupeOptions({ ...baseParams, clientMutationId: 'k-settled' }),
      async () => ({ id: 'settled-1' })
    )
    expect(ledger.size).toBe(2)

    // Before the 60s retention floor elapses, k-settled cannot be evicted and unguarded mobile retries replay safely.
    await expect(
      ledger.run(
        worktreeCreateDedupeOptions({ ...baseParams, clientMutationId: 'k-too-early' }),
        async () => ({ id: 'too-early' })
      )
    ).rejects.toMatchObject({
      code: 'mutation_ledger_full',
      data: { effectsApplied: false }
    })
    const mobileReplay = await ledger.run(
      worktreeCreateDedupeOptions({ ...baseParams, clientMutationId: 'k-settled' }),
      async () => ({ id: 'duplicate-should-not-run' })
    )
    expect(mobileReplay).toEqual({ id: 'settled-1' })

    // Once past the retention floor (but before TTL), k-settled is evictable while k-inflight stays protected.
    vi.advanceTimersByTime(WORKTREE_CREATE_MIN_RETENTION_MS)
    const secondInflightGate = deferred<{ id: string }>()
    const secondInflight = ledger.run(
      worktreeCreateDedupeOptions({ ...baseParams, clientMutationId: 'k-inflight-2' }),
      () => secondInflightGate.promise
    )
    expect(ledger.size).toBe(2)

    // Evicted key with replayOnly refuses rather than running a duplicate create.
    await expect(
      ledger.run(
        worktreeCreateDedupeOptions({
          ...baseParams,
          clientMutationId: 'k-settled',
          clientMutationReplayOnly: true
        }),
        async () => ({ id: 'duplicate-should-not-run' })
      )
    ).rejects.toMatchObject({
      code: RETRY_NOT_REPLAYABLE_CODE,
      data: { effectsApplied: false, requestId: 'k-settled', reason: 'receipt_absent' }
    })

    // All 2 slots are now in-flight: a third unique fresh key is refused without unbounded growth.
    await expect(
      ledger.run(
        worktreeCreateDedupeOptions({ ...baseParams, clientMutationId: 'k-overflow' }),
        async () => ({ id: 'overflow' })
      )
    ).rejects.toMatchObject({
      code: 'mutation_ledger_full',
      data: { effectsApplied: false }
    })
    expect(ledger.size).toBe(2)

    // Original in-flight entry is still deduped cleanly.
    const joined = ledger.run(
      worktreeCreateDedupeOptions({
        ...baseParams,
        clientMutationId: 'k-inflight',
        clientMutationReplayOnly: true
      }),
      async () => ({ id: 'duplicate-should-not-run' })
    )
    inflightGate.resolve({ id: 'inflight-1' })
    secondInflightGate.resolve({ id: 'inflight-2' })
    expect(await inflight).toEqual({ id: 'inflight-1' })
    expect(await joined).toEqual({ id: 'inflight-1' })
    expect(await secondInflight).toEqual({ id: 'inflight-2' })
    ledger.dispose()
  })
})

describe('folder workspace create retry identity', () => {
  it('replays the original workspace after an ambiguous timeout without running setup twice', async () => {
    const ledger = new WorktreeCreateIdempotencyLedger(60_000, 16)
    const params = {
      projectGroupId: 'group-1',
      name: 'task-42',
      clientMutationId: '33333333-3333-4333-8333-333333333333'
    }
    const create = vi.fn(async () => ({
      folderWorkspace: { id: 'folder-1' },
      setup: { id: 'setup-1' }
    }))
    const first = await ledger.run(folderWorkspaceCreateDedupeOptions(params), create)
    expect(create).toHaveBeenCalledTimes(1)
    // The caller loses the first response, then retries with the same identity in replay-only mode.
    const replay = await ledger.run(
      folderWorkspaceCreateDedupeOptions({ ...params, clientMutationReplayOnly: true }),
      create
    )

    expect(replay).toEqual(first)
    expect(create).toHaveBeenCalledTimes(1)
    ledger.dispose()
  })

  it('refuses an unknown replay-only folder create instead of treating it as a fresh create', async () => {
    const ledger = new WorktreeCreateIdempotencyLedger(60_000, 16)
    const create = vi.fn(async () => ({ folderWorkspace: { id: 'duplicate' } }))
    await expect(
      ledger.run(
        folderWorkspaceCreateDedupeOptions({
          projectGroupId: 'group-1',
          clientMutationId: '55555555-5555-4555-8555-555555555555',
          clientMutationReplayOnly: true
        }),
        create
      )
    ).rejects.toMatchObject({ code: RETRY_NOT_REPLAYABLE_CODE })
    expect(create).not.toHaveBeenCalled()
    ledger.dispose()
  })

  it('rejects replay-only requests without an identity in the RPC schema', () => {
    expect(() =>
      FolderWorkspaceCreate.parse({ projectGroupId: 'group-1', clientMutationReplayOnly: true })
    ).toThrow('clientMutationReplayOnly requires clientMutationId')
  })
})
