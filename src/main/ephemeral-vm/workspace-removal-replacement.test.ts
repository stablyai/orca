import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { removeTempDirs } from '../../shared/testing/remove-temp-dirs.test-support'
import {
  listEphemeralVmRuntimes,
  upsertEphemeralVmRuntime
} from '../../shared/remote-runtime/ephemeral-vm-store/ephemeral-vm-runtime-store'
import { toRuntimeExecutionHostId } from '../../shared/execution-host/execution-host'
import { recipeWorkspaceRemovalRouting, removeRecipeWorkspace } from './workspace-removal'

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

async function deleteLastWorkspace(userDataPath: string, alreadyGone = false) {
  const result = await removeRecipeWorkspace(
    userDataPath,
    {
      worktree: `id:${worktreeId}`,
      hostId: toRuntimeExecutionHostId(environmentId),
      destroyHost: true
    },
    {
      call: async (_, method) =>
        method === 'worktree.rm' && alreadyGone
          ? { id: '1', ok: false, error: { code: 'selector_not_found', message: 'Gone' } }
          : {
              id: '2',
              ok: true,
              result:
                method === 'worktree.rm'
                  ? { removed: true }
                  : { worktrees: [], vmCommitsOnRemotes: true },
              _meta: { runtimeId: environmentId }
            },
      cleanup: async () => {
        throw new Error('destroy would lose a commit with no ref')
      }
    }
  )

  expect(result.host.state).toBe('kept')
  expect(listEphemeralVmRuntimes(userDataPath)[0]?.keepForCommitRecovery).toBe(true)
}

it('keeps the VM on a retry without the removal result even when every ref was pushed', async () => {
  await deleteLastWorkspace(seedRecipeRuntime(), true)
})

it('keeps a detached commit left by a phone-deleted sibling after the owner is removed', async () => {
  const userDataPath = seedRecipeRuntime()
  const routing = recipeWorkspaceRemovalRouting(() => userDataPath)
  const settle = routing.trackRelayed(environmentId)
  settle({ ok: true, result: { removed: true, unsavedDetachedHead: 'a'.repeat(40) } })
  await deleteLastWorkspace(userDataPath)
})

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
