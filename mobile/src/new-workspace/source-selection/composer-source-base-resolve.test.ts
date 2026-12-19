import { describe, expect, it } from 'vitest'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { createFakeRpcClient } from '../../mobile-web-shell/test-support/bridge-host-test-fakes'
import { resolveComposerMrBase } from './composer-source-base-resolve'

function fakeClientReturning(result: unknown): RpcClient {
  return {
    ...createFakeRpcClient(),
    sendRequest: async () => ({ id: 'req-1', ok: true, result })
  }
}

describe('resolveComposerMrBase', () => {
  it('keeps an explicit branchNameOverride from the host', async () => {
    const resolved = await resolveComposerMrBase({
      client: fakeClientReturning({
        baseBranch: 'origin/TASK-123',
        pushTarget: { remoteName: 'origin', branchName: 'other' },
        branchNameOverride: '  TASK-123  '
      }),
      repoId: 'repo-1',
      mrIid: 42,
      sourceBranch: 'fallback-branch'
    })

    expect(resolved.branchNameOverride).toBe('TASK-123')
  })

  it('recovers branchNameOverride from pushTarget.branchName for older hosts', async () => {
    const resolved = await resolveComposerMrBase({
      client: fakeClientReturning({
        baseBranch: 'origin/TASK-123',
        pushTarget: { remoteName: 'origin', branchName: 'TASK-123' }
      }),
      repoId: 'repo-1',
      mrIid: 42,
      sourceBranch: 'fallback-branch'
    })

    expect(resolved.branchNameOverride).toBe('TASK-123')
  })

  it('omits branchNameOverride when a legacy host omits both branchNameOverride and pushTarget', async () => {
    const resolved = await resolveComposerMrBase({
      client: fakeClientReturning({
        baseBranch: '0123456789abcdef0123456789abcdef01234567'
      }),
      repoId: 'repo-1',
      mrIid: 42,
      sourceBranch: '  TASK-123  '
    })

    expect(resolved.branchNameOverride).toBeUndefined()
  })
})
