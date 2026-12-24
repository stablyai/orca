import '../../shared/remote-runtime/host-store/environment-store-worker-test-fixture'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  listEphemeralVmRuntimes,
  updateEphemeralVmRuntimeStatus,
  upsertEphemeralVmRuntime
} from '../../shared/remote-runtime/ephemeral-vm-store/ephemeral-vm-runtime-store'
import { removeTempDirs } from '../../shared/testing/remove-temp-dirs.test-support'
import type { Store } from '../persistence/loading-store/store'
import { cleanupOwnedEphemeralVmRuntime } from './owned-runtime-cleanup'
import { cleanupEphemeralVmRuntime } from './runtime-service'
import { attachEphemeralVmRuntimeToWorkspace } from './runtime-attachment'
import {
  mutateEphemeralVmRuntime,
  writeEphemeralVmRuntimeStatus
} from '../../shared/remote-runtime/ephemeral-vm-store/ephemeral-vm-runtime-store-mutations'

const getRecipeContextMock = vi.hoisted(() => vi.fn())

vi.mock('electron', () => ({ ipcMain: {} }))
vi.mock('../ipc/ephemeral-vm/ephemeral-vm-recipe-context', () => ({
  getRuntimeRecipeContext: getRecipeContextMock
}))

describe('ephemeral VM cleanup', () => {
  let userDataPath: string
  const runtimeId = 'rt-1'

  beforeEach(() => {
    userDataPath = mkdtempSync(join(tmpdir(), 'orca-vm-cleanup-'))
  })
  afterEach(() => removeTempDirs([userDataPath]))

  function seed(lifecycle: { destroy: string } | { destroyDisabled: true }) {
    const recipe = { id: 'dev', name: 'Dev', create: 'create', ...lifecycle }
    const repoPath = join(userDataPath, 'removed-repo')
    upsertEphemeralVmRuntime(userDataPath, {
      id: runtimeId,
      recipeId: recipe.id,
      recipe,
      repoPath,
      status: 'running',
      cleanupStatus: 'destroyDisabled' in recipe ? 'disabled' : 'not_started',
      createdAt: 1,
      updatedAt: 1,
      recipeResult: {
        schemaVersion: 1,
        pairingCode: 'test',
        projectRoot: '/workspace',
        userData: { resourceId: 'vm-1' }
      }
    })
    return { userDataPath, runtimeId, recipe, repoPath, now: 42 }
  }

  it('preserves a concurrent cleaned/disabled runtime when recipe lookup rejects', async () => {
    seed({ destroyDisabled: true })
    getRecipeContextMock.mockRejectedValueOnce(new Error('repo removed'))

    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: getRuntimeRecipeContext is mocked so store methods are never called.
    const unusedStore = {} as Store
    const cleaning = cleanupOwnedEphemeralVmRuntime(unusedStore, userDataPath, runtimeId)
    updateEphemeralVmRuntimeStatus(userDataPath, runtimeId, { status: 'cleaned' })

    expect(await cleaning).toMatchObject({ status: 'cleaned', cleanupStatus: 'disabled' })
    expect(listEphemeralVmRuntimes(userDataPath)[0].status).toBe('cleaned')
  })

  it('records a retryable failure when destroy rejects for a missing checkout', async () => {
    const result = await cleanupEphemeralVmRuntime(seed({ destroy: 'destroy' }))

    expect(result).toMatchObject({ ok: false, error: expect.stringContaining('ENOENT') })
    expect(listEphemeralVmRuntimes(userDataPath)).toMatchObject([
      {
        status: 'cleanup_failed',
        cleanupStatus: 'failed',
        cleanupLastAttemptAt: 42,
        cleanupLastError: expect.stringContaining('ENOENT'),
        recipe: { destroy: 'destroy' },
        recipeResult: { userData: { resourceId: 'vm-1' } }
      }
    ])
  })

  it('finishes disabled destroy even when the checkout is missing', async () => {
    const result = await cleanupEphemeralVmRuntime(seed({ destroyDisabled: true }))

    expect(result).toMatchObject({ ok: true, skipped: true })
    expect(listEphemeralVmRuntimes(userDataPath)).toMatchObject([
      { status: 'cleaned', cleanupStatus: 'disabled' }
    ])
  })

  it('does not reattach a workspace after the worker records cleanup', async () => {
    seed({ destroyDisabled: true })
    await mutateEphemeralVmRuntime(userDataPath, { kind: 'migrateLegacy' })
    const cleanup = writeEphemeralVmRuntimeStatus(userDataPath, runtimeId, {
      status: 'cleanup_pending'
    })
    const attach = attachEphemeralVmRuntimeToWorkspace({
      userDataPath,
      runtimeId,
      workspaceId: 'refused-workspace'
    })
    await Promise.all([cleanup, expect(attach).rejects.toThrow('Cannot attach')])
    expect(listEphemeralVmRuntimes(userDataPath)[0]).toMatchObject({ status: 'cleanup_pending' })
    expect(listEphemeralVmRuntimes(userDataPath)[0].workspaceId).toBeUndefined()
  })
})
