import { describe, expect, it, vi } from 'vitest'
import { RETRY_NOT_REPLAYABLE_CODE } from '../../shared/orchestration/orchestration-retry-request-id'
import {
  WORKTREE_CREATE_IDEMPOTENCY_RUNTIME_CAPABILITY,
  WORKTREE_CREATE_REPLAY_ONLY_RUNTIME_CAPABILITY
} from '../../shared/remote-runtime/protocol/worktree-runtime-capabilities'
import {
  WORKTREE_CREATE_TIMEOUT_MS,
  WORKTREE_SET_TIMEOUT_MS
} from '../../shared/worktree/creation/worktree-create-timeout'
import {
  WorktreeCreateIdempotencyLedger,
  worktreeCreateDedupeOptions
} from '../../main/runtime/workspaces/creation/worktree-create-idempotency'
import { RuntimeClient } from '../runtime/client'
import { workspaceMutationTimeoutMs } from '../runtime/connection/runtime-request-timeout'
import { RuntimeClientError, RuntimeRpcFailureError } from '../runtime/connection/types'
import {
  attachWorktreeCreateRecovery,
  createWorktreeIdempotently,
  readWorktreeCreateRetryRequestFlag
} from './worktree-create-idempotency'

const REQUEST_ID = '22222222-2222-4222-8222-222222222222'

function readRecord(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error('Expected object record')
  }
  return Object.fromEntries(Object.entries(value))
}

function readStringArray(value: unknown): string[] {
  if (!Array.isArray(value) || !value.every((item): item is string => typeof item === 'string')) {
    throw new Error('Expected string array')
  }
  return value
}

describe('worktree create CLI timeout budget and idempotent retry', () => {
  it('assigns extended timeout budgets to worktree.create, create-worktree launches, and worktree.set', () => {
    expect(workspaceMutationTimeoutMs('worktree.create', { repo: 'id:r1' })).toBe(
      WORKTREE_CREATE_TIMEOUT_MS
    )
    expect(
      workspaceMutationTimeoutMs('agent.launch', { target: { kind: 'create-worktree' } })
    ).toBe(WORKTREE_CREATE_TIMEOUT_MS)
    expect(
      workspaceMutationTimeoutMs('agent.launchReplay', { target: { kind: 'create-worktree' } })
    ).toBe(WORKTREE_CREATE_TIMEOUT_MS)
    expect(workspaceMutationTimeoutMs('agent.launch', { target: { kind: 'existing' } })).toBe(0)
    expect(workspaceMutationTimeoutMs('worktree.set', { worktree: 'id:wt' })).toBe(
      WORKTREE_SET_TIMEOUT_MS
    )
    expect(workspaceMutationTimeoutMs('worktree.list', {})).toBe(0)
  })

  it('attaches requestId, check command, and replay-only --retry-request command on runtime_timeout', () => {
    const recovered = attachWorktreeCreateRecovery(
      new RuntimeClientError(
        'runtime_timeout',
        'Timed out waiting for the Orca runtime to respond. Restart Orca and try again.'
      ),
      {
        requestId: REQUEST_ID,
        name: 'my-task',
        flags: new Map([
          ['name', 'my-task'],
          ['environment', 'wsl-box']
        ]),
        rawArgs: [
          'worktree',
          'create',
          '--name',
          'my-task',
          '--environment',
          'wsl-box',
          '--retry-request',
          '00000000-0000-4000-8000-000000000000',
          '--json'
        ]
      }
    )

    expect(recovered).toBeInstanceOf(RuntimeClientError)
    if (!(recovered instanceof RuntimeClientError)) {
      throw new Error('Expected RuntimeClientError')
    }
    expect(recovered.code).toBe('runtime_timeout')
    expect(recovered.message).toContain(REQUEST_ID)
    expect(recovered.message).not.toContain('Restart Orca and try again.')
    expect(recovered.data).toMatchObject({
      requestId: REQUEST_ID,
      worktreeCreateOutcome: 'unknown',
      retrySafe: true,
      recovery: {
        requestId: REQUEST_ID,
        disposition: 'outcome_unknown',
        replayOnly: true,
        checkCommand: expect.arrayContaining([
          'worktree',
          'ps',
          '--environment',
          'wsl-box',
          '--json'
        ]),
        retryCommand: expect.arrayContaining([
          'worktree',
          'create',
          '--name',
          'my-task',
          '--retry-request',
          REQUEST_ID
        ])
      }
    })
    const data = readRecord(recovered.data)
    const recovery = readRecord(data.recovery)
    const retryCommand = readStringArray(recovery.retryCommand)
    expect(retryCommand.filter((arg) => arg === '--retry-request')).toHaveLength(1)
  })

  it('omits recovery commands when --pairing-code is present and leaves unsent/RPC errors untouched', () => {
    const pairingRecovered = attachWorktreeCreateRecovery(
      new RuntimeClientError('runtime_timeout', 'Timed out waiting for remote runtime.'),
      {
        requestId: REQUEST_ID,
        name: 'secret-task',
        flags: new Map([['pairing-code', 'orca://pair?secret=1']]),
        rawArgs: [
          'worktree',
          'create',
          '--name',
          'secret-task',
          '--pairing-code',
          'orca://pair?secret=1'
        ]
      }
    )
    expect(pairingRecovered).toBeInstanceOf(RuntimeClientError)
    if (!(pairingRecovered instanceof RuntimeClientError)) {
      throw new Error('Expected RuntimeClientError')
    }
    const recovery = readRecord(readRecord(pairingRecovered.data).recovery)
    expect(recovery).toEqual({
      requestId: REQUEST_ID,
      disposition: 'outcome_unknown',
      replayOnly: true
    })

    const unsent = new RuntimeClientError('runtime_timeout', 'Timed out before send.', {
      requestSent: false
    })
    expect(
      attachWorktreeCreateRecovery(unsent, {
        requestId: REQUEST_ID,
        name: 'unsent-task',
        flags: new Map()
      })
    ).toBe(unsent)

    const refusal = new RuntimeRpcFailureError({
      id: 'rpc-1',
      ok: false,
      error: { code: 'request_mismatch', message: 'Different parameters.' },
      _meta: { runtimeId: 'rt-1' }
    })
    expect(
      attachWorktreeCreateRecovery(refusal, {
        requestId: REQUEST_ID,
        name: 'bad-retry',
        flags: new Map()
      })
    ).toBe(refusal)
  })

  it('rejects --retry-request combined with --agent and malformed request IDs', () => {
    expect(() =>
      readWorktreeCreateRetryRequestFlag(new Map([['retry-request', REQUEST_ID]]), true)
    ).toThrow('--retry-request cannot be used with --agent')
    expect(() =>
      readWorktreeCreateRetryRequestFlag(new Map([['retry-request', 'not-a-uuid']]), false)
    ).toThrow('--retry-request must be the UUID')
  })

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

  it('does not attach unknown-outcome recovery when an explicit --retry-request fails before dispatch', async () => {
    const client = new RuntimeClient(process.cwd(), undefined, null, 'remote-box')
    const preDispatchTimeout = new RuntimeClientError(
      'runtime_timeout',
      'Timed out waiting for status preflight.'
    )
    vi.spyOn(client, 'call').mockRejectedValue(preDispatchTimeout)

    let caught: unknown
    try {
      await createWorktreeIdempotently({
        client,
        create: { repo: 'id:repo-1', name: 'x' },
        name: 'x',
        flags: new Map([['retry-request', REQUEST_ID]]),
        retryRequestId: REQUEST_ID
      })
    } catch (error) {
      caught = error
    }
    expect(caught).toBe(preDispatchTimeout)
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
