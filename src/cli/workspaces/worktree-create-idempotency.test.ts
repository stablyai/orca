import { describe, expect, it, vi } from 'vitest'
import { RETRY_NOT_REPLAYABLE_CODE } from '../../shared/orchestration/orchestration-retry-request-id'
import {
  WORKTREE_CREATE_IDEMPOTENCY_RUNTIME_CAPABILITY,
  WORKTREE_CREATE_REPLAY_ONLY_RUNTIME_CAPABILITY
} from '../../shared/remote-runtime/protocol/worktree-runtime-capabilities'
import {
  WorktreeCreateIdempotencyLedger,
  worktreeCreateDedupeOptions
} from '../../main/runtime/workspaces/creation/worktree-create-idempotency'
import { RuntimeClient } from '../runtime/client'
import { RuntimeClientError } from '../runtime/connection/types'
import { createWorktreeIdempotently } from './worktree-create-idempotency'

const REQUEST_ID = '22222222-2222-4222-8222-222222222222'

function readRecord(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error('Expected object record')
  }
  return Object.fromEntries(Object.entries(value))
}

describe('worktree create CLI timeout budget and idempotent retry', () => {
  it('gates explicit --retry-request via same-connection requestSelection and refuses hosts lacking replay-only capability', async () => {
    const client = new RuntimeClient(process.cwd(), undefined, null, 'remote-box')
    let dispatched = false
    vi.spyOn(client, 'call').mockImplementation(async (_method, params, options) => {
      expect(options?.requestSelection).toBeDefined()
      options?.requestSelection?.paramsForStatus({
        capabilities: [WORKTREE_CREATE_IDEMPOTENCY_RUNTIME_CAPABILITY]
      })
      dispatched = true
      return { id: 'unexpected', ok: true, result: params, _meta: { runtimeId: 'old-rt' } }
    })

    await expect(
      createWorktreeIdempotently({
        client,
        create: { repo: 'id:repo-1', name: 'x' },
        name: 'x',
        flags: new Map([['retry-request', REQUEST_ID]]),
        retryRequestId: REQUEST_ID
      })
    ).rejects.toMatchObject({
      code: 'incompatible_runtime',
      data: {
        effectsApplied: false,
        requestSent: false,
        requires: WORKTREE_CREATE_REPLAY_ONLY_RUNTIME_CAPABILITY
      }
    })
    expect(dispatched).toBe(false)
  })

  it('joins a still-in-flight timed-out create, replays after completion, and refuses expired retries without duplicating', async () => {
    const ledger = new WorktreeCreateIdempotencyLedger(60_000, 16)
    let serverCreateCount = 0
    let ledgerInvocations = 0
    let signalSecondLedgerInvocation!: () => void
    const secondLedgerInvocation = new Promise<void>((resolve) => {
      signalSecondLedgerInvocation = resolve
    })
    let resolveServerCreate!: (value: { worktree: { id: string; displayName: string } }) => void
    let dropFirstReply = true

    const client = new RuntimeClient(process.cwd(), undefined, null, null)
    vi.spyOn(client, 'call').mockImplementation(async (method, params, options) => {
      expect(method).toBe('worktree.create')
      const selected = options?.requestSelection
        ? options.requestSelection.paramsForStatus({
            capabilities: [
              WORKTREE_CREATE_IDEMPOTENCY_RUNTIME_CAPABILITY,
              WORKTREE_CREATE_REPLAY_ONLY_RUNTIME_CAPABILITY
            ]
          })
        : params
      options?.requestSelection?.onDispatch?.()
      const record = readRecord(selected)
      const mutationId =
        typeof record.clientMutationId === 'string' ? record.clientMutationId : undefined
      const replayOnly = record.clientMutationReplayOnly === true
      const serverPromise = ledger.run(
        worktreeCreateDedupeOptions({
          ...record,
          clientMutationId: mutationId,
          clientMutationReplayOnly: replayOnly
        }),
        () => {
          serverCreateCount += 1
          return new Promise<{ worktree: { id: string; displayName: string } }>((resolve) => {
            resolveServerCreate = resolve
          })
        }
      )
      ledgerInvocations += 1
      if (ledgerInvocations === 2) {
        signalSecondLedgerInvocation()
      }
      if (dropFirstReply) {
        dropFirstReply = false
        throw new RuntimeClientError(
          'runtime_timeout',
          'Timed out waiting for the Orca runtime to respond.'
        )
      }
      const result = await serverPromise
      return { id: 'rpc-ok', ok: true, result, _meta: { runtimeId: 'rt-1' } }
    })

    const createPayload = { repo: 'id:repo-1', name: 'feature-wsl', setupDecision: 'skip' }
    let firstError: unknown
    try {
      await createWorktreeIdempotently({
        client,
        create: createPayload,
        name: 'feature-wsl',
        flags: new Map([['name', 'feature-wsl']]),
        rawArgs: ['worktree', 'create', '--name', 'feature-wsl', '--json']
      })
    } catch (error) {
      firstError = error
    }

    expect(firstError).toBeInstanceOf(RuntimeClientError)
    if (!(firstError instanceof RuntimeClientError)) {
      throw new Error('Expected RuntimeClientError')
    }
    const requestId = readRecord(firstError.data).requestId
    expect(typeof requestId).toBe('string')
    if (typeof requestId !== 'string') {
      throw new Error('Expected requestId string')
    }
    expect(serverCreateCount).toBe(1)

    // Retry while the original server create is genuinely still unsettled -> joins it.
    const joinedRetry = createWorktreeIdempotently({
      client,
      create: createPayload,
      name: 'feature-wsl',
      flags: new Map([
        ['name', 'feature-wsl'],
        ['retry-request', requestId]
      ]),
      rawArgs: [
        'worktree',
        'create',
        '--name',
        'feature-wsl',
        '--retry-request',
        requestId,
        '--json'
      ],
      retryRequestId: requestId
    })

    await secondLedgerInvocation
    expect(serverCreateCount).toBe(1)
    resolveServerCreate({ worktree: { id: 'repo-1::/w/feature-wsl', displayName: 'feature-wsl' } })
    const joinedResult = await joinedRetry
    expect(joinedResult.result.worktree.id).toBe('repo-1::/w/feature-wsl')
    expect(serverCreateCount).toBe(1)

    // Retry again after server completion -> replays recorded result without creating a second worktree.
    const postSuccessRetry = await createWorktreeIdempotently({
      client,
      create: createPayload,
      name: 'feature-wsl',
      flags: new Map([
        ['name', 'feature-wsl'],
        ['retry-request', requestId]
      ]),
      retryRequestId: requestId
    })
    expect(postSuccessRetry.result.worktree.id).toBe('repo-1::/w/feature-wsl')
    expect(serverCreateCount).toBe(1)

    // After host restart/expiry (ledger cleared), explicit --retry-request refuses instead of creating a duplicate.
    ledger.dispose()
    await expect(
      createWorktreeIdempotently({
        client,
        create: createPayload,
        name: 'feature-wsl',
        flags: new Map([
          ['name', 'feature-wsl'],
          ['retry-request', requestId]
        ]),
        retryRequestId: requestId
      })
    ).rejects.toMatchObject({
      code: RETRY_NOT_REPLAYABLE_CODE,
      data: { effectsApplied: false, requestId, reason: 'receipt_absent' }
    })
    expect(serverCreateCount).toBe(1)
  })
})
