import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { removeTempDirs } from '../../shared/testing/remove-temp-dirs.test-support'
import { upsertEphemeralVmRuntime } from '../../shared/remote-runtime/ephemeral-vm-store/ephemeral-vm-runtime-store'
import { toRuntimeExecutionHostId } from '../../shared/execution-host/execution-host'
import { ownsRecipeWorkspaceRemoval, removeRecipeWorkspace } from './workspace-removal'

const tempDirs: string[] = []
const environmentId = 'env-1'
const worktreeId = 'repo::/workspace/feature'

afterEach(() => {
  removeTempDirs(tempDirs.splice(0))
})

function seedRecipeRuntime(shortcut = false): string {
  const userDataPath = mkdtempSync(join(tmpdir(), 'orca-recipe-removal-replacement-'))
  tempDirs.push(userDataPath)
  upsertEphemeralVmRuntime(userDataPath, {
    id: 'rt-1',
    recipeId: 'recipe-1',
    recipe: {
      id: 'recipe-1',
      name: 'Test VM',
      create: './create.sh',
      destroy: './destroy.sh',
      ...(shortcut ? { checkoutMode: 'provisioned-root' } : {})
    },
    ...(shortcut ? { fromVmShortcut: true } : {}),
    status: 'running',
    cleanupStatus: 'not_started',
    runtimeEnvironmentId: environmentId,
    workspaceId: worktreeId,
    createdAt: 1_000,
    updatedAt: 1_000,
    recipeResult: {
      ...(shortcut ? { schemaVersion: 2, checkoutMode: 'provisioned-root' } : { schemaVersion: 1 }),
      connection: {
        type: 'ssh',
        projectRoot: shortcut ? '/workspace/feature' : '/workspace',
        target: { label: 'Test VM', host: 'vm.example.invalid', port: 22, username: 'dev' }
      },
      userData: { resourceId: 'res-1' }
    }
  })
  return userDataPath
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

it('routes shortcut VM destruction to the provisioning host and refuses it before cleanup', async () => {
  const userDataPath = seedRecipeRuntime(true)
  const params = {
    worktree: `id:${worktreeId}`,
    hostId: toRuntimeExecutionHostId(environmentId),
    destroyHost: true as const,
    force: true
  }
  expect(ownsRecipeWorkspaceRemoval(userDataPath, params)).toBe(true)
  await expect(
    removeRecipeWorkspace(userDataPath, params, {
      call: async () => {
        throw new Error('Remote checkout removal must not run')
      },
      cleanup: async () => {
        throw new Error('VM destroy must not run')
      }
    })
  ).rejects.toMatchObject({
    code: 'recipe_host_desktop_confirmation_required',
    message: 'Delete this VM from its workspace on the Orca desktop that created it.'
  })
})
