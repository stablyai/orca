import { describe, expect, it, vi } from 'vitest'
import { WORKTREE_CREATE_IDEMPOTENCY_RUNTIME_CAPABILITY } from '../../shared/remote-runtime/protocol/worktree-runtime-capabilities'
import { RuntimeClient } from '../runtime/client'
import { RuntimeClientError } from '../runtime/connection/types'
import {
  attachWorktreeCreateRecovery,
  createWorktreeIdempotently
} from './worktree-create-idempotency'

const REQUEST_ID = '22222222-2222-4222-8222-222222222222'

describe('worktree create recovery server selection', () => {
  it('repeats an explicit runtime host as --environment in the check command', () => {
    const recovered = attachWorktreeCreateRecovery(
      new RuntimeClientError(
        'runtime_timeout',
        'Timed out waiting for the Orca runtime to respond.'
      ),
      {
        requestId: REQUEST_ID,
        name: 'benchmark',
        flags: new Map([
          ['host', 'runtime:env-123'],
          ['name', 'benchmark']
        ]),
        rawArgs: [
          'worktree',
          'create',
          '--project',
          'github:stablyai/orca',
          '--host',
          'runtime:env-123',
          '--name',
          'benchmark',
          '--json'
        ]
      }
    )
    expect(recovered).toBeInstanceOf(RuntimeClientError)
    if (!(recovered instanceof RuntimeClientError)) {
      throw new Error('Expected RuntimeClientError')
    }
    expect(recovered.data).toMatchObject({
      recovery: {
        checkCommand: expect.arrayContaining([
          'worktree',
          'ps',
          '--environment',
          'env-123',
          '--json'
        ])
      }
    })
  })

  it('keeps the selected runtime host in the replay-only refusal hint', async () => {
    const client = new RuntimeClient(process.cwd(), undefined, null, 'env-123')
    vi.spyOn(client, 'call').mockImplementation(async (_method, _params, options) => {
      options?.requestSelection?.paramsForStatus({
        capabilities: [WORKTREE_CREATE_IDEMPOTENCY_RUNTIME_CAPABILITY]
      })
      return { id: 'unexpected', ok: true, result: {}, _meta: { runtimeId: 'old-rt' } }
    })

    await expect(
      createWorktreeIdempotently({
        client,
        create: { repo: 'id:repo-1', name: 'x' },
        name: 'x',
        flags: new Map([
          ['retry-request', REQUEST_ID],
          ['host', 'runtime:env-123']
        ]),
        retryRequestId: REQUEST_ID
      })
    ).rejects.toMatchObject({
      code: 'incompatible_runtime',
      message: expect.stringContaining('worktree ps --json --environment env-123')
    })
  })
})
