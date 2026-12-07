import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { removeTempDirs } from '../../shared/testing/remove-temp-dirs.test-support'
import { upsertEphemeralVmRuntime } from '../../shared/remote-runtime/ephemeral-vm-store/ephemeral-vm-runtime-store'
import type { RuntimeRpcResponse } from '../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import { toRuntimeExecutionHostId } from '../../shared/execution-host/execution-host'
import { removeRecipeWorkspace } from './workspace-removal'

const tempDirs: string[] = []
const environmentId = 'env-1'
const worktreeId = 'repo::/workspace/feature'

afterEach(() => {
  removeTempDirs(tempDirs.splice(0))
})

function seedRecipeRuntime(): string {
  const userDataPath = mkdtempSync(join(tmpdir(), 'orca-recipe-removal-replacement-'))
  tempDirs.push(userDataPath)
  upsertEphemeralVmRuntime(userDataPath, {
    id: 'rt-1',
    recipeId: 'recipe-1',
    recipe: { id: 'recipe-1', name: 'Test VM', create: './create.sh', destroy: './destroy.sh' },
    status: 'running',
    cleanupStatus: 'not_started',
    runtimeEnvironmentId: environmentId,
    workspaceId: worktreeId,
    createdAt: 1_000,
    updatedAt: 1_000,
    recipeResult: {
      schemaVersion: 1,
      connection: {
        type: 'ssh',
        projectRoot: '/workspace',
        target: { label: 'Test VM', host: 'vm.example.invalid', port: 22, username: 'dev' }
      },
      userData: { resourceId: 'res-1' }
    }
  })
  return userDataPath
}

/** The environment answers worktree.rm with `rmResult`; its worktree.list is unavailable, so the VM stays. */
function removeWithEnvironmentAnswer(rmResult: Record<string, unknown>) {
  const call = async (
    _environmentId: string,
    method: string
  ): Promise<RuntimeRpcResponse<unknown>> =>
    method === 'worktree.rm'
      ? { id: '1', ok: true, result: rmResult, _meta: { runtimeId: environmentId } }
      : {
          id: '2',
          ok: false,
          error: { code: 'internal_error', message: 'unavailable' },
          _meta: { runtimeId: environmentId }
        }
  return removeRecipeWorkspace(
    seedRecipeRuntime(),
    { worktree: `id:${worktreeId}`, hostId: toRuntimeExecutionHostId(environmentId), force: true },
    {
      call,
      cleanup: async () => {
        throw new Error('the environment must not be destroyed while it may still hold workspaces')
      }
    },
    (destroy) => destroy(),
    { attempts: 1, intervalMs: 1 }
  )
}

it('treats replacementCheckoutAtPath as settled without polling worktree.show or destroying the VM', async () => {
  const userDataPath = seedRecipeRuntime()
  const call = vi.fn(async () => ({
    id: '1',
    ok: true as const,
    result: { removed: false, replacementCheckoutAtPath: true },
    _meta: { runtimeId: environmentId }
  }))
  const cleanup = vi.fn(async () => {
    throw new Error('cleanup must not run when a replacement checkout owns the path')
  })

  const result = await removeRecipeWorkspace(
    userDataPath,
    {
      worktree: `id:${worktreeId}`,
      hostId: toRuntimeExecutionHostId(environmentId),
      destroyHost: true,
      force: true
    },
    { call, cleanup },
    (destroy) => destroy(),
    { attempts: 60, intervalMs: 1 }
  )

  expect(result).toEqual({
    removed: false,
    replacementCheckoutAtPath: true,
    host: { runtimeId: 'rt-1', state: 'kept' }
  })
  expect(call).toHaveBeenCalledTimes(1)
  expect(call).toHaveBeenCalledWith(
    environmentId,
    'worktree.rm',
    expect.objectContaining({
      worktree: `id:${worktreeId}`,
      hostId: 'local',
      waitForBackgroundRemoval: true
    })
  )
  expect(cleanup).not.toHaveBeenCalled()
})

it('forwards an unconfirmed kept path from the environment with its gate', async () => {
  const result = await removeWithEnvironmentAnswer({
    removed: false,
    replacementCheckoutAtPath: true,
    replacementCheckoutUnconfirmed: true
  })

  expect(result).toEqual({
    removed: false,
    replacementCheckoutAtPath: true,
    replacementCheckoutUnconfirmed: true,
    host: { runtimeId: 'rt-1', state: 'kept' }
  })
})

it('keeps the path without the qualifier when the environment sends a malformed one', async () => {
  const result = await removeWithEnvironmentAnswer({
    removed: false,
    replacementCheckoutAtPath: true,
    replacementCheckoutUnconfirmed: 'yes'
  })

  expect(result).toEqual({
    removed: false,
    replacementCheckoutAtPath: true,
    host: { runtimeId: 'rt-1', state: 'kept' }
  })
})

it('drops a stray qualifier from a removal that was not kept', async () => {
  const result = await removeWithEnvironmentAnswer({
    removed: true,
    replacementCheckoutUnconfirmed: true
  })

  expect(result).toEqual({ removed: true, host: { runtimeId: 'rt-1', state: 'kept' } })
})
