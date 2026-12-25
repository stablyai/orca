import { existsSync, mkdtempSync } from 'node:fs'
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
import { cleanupEphemeralVmRuntime, provisionEphemeralVmRuntime } from './runtime-service'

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

  it('keeps a failed provision without a result for manual cleanup', async () => {
    const result = await provisionEphemeralVmRuntime({
      userDataPath,
      repoPath: userDataPath,
      recipe: {
        id: 'dev',
        name: 'Dev',
        checkoutMode: 'provisioned-root',
        create: 'exit 1',
        destroy: 'echo destroyed > destroyed'
      }
    })

    expect(result.ok).toBe(false)
    expect(existsSync(join(userDataPath, 'destroyed'))).toBe(false)
    expect(listEphemeralVmRuntimes(userDataPath)).toMatchObject([
      {
        status: 'failed',
        cleanupStatus: 'not_started',
        recipe: { destroy: 'echo destroyed > destroyed' }
      }
    ])
  })

  it('lets destroy finish after the create signal has been cancelled', async () => {
    const controller = new AbortController()
    const result = await provisionEphemeralVmRuntime({
      userDataPath,
      repoPath: userDataPath,
      recipe: {
        id: 'dev',
        name: 'Dev',
        checkoutMode: 'provisioned-root',
        create: 'echo started',
        destroy: 'echo destroyed > destroyed'
      },
      signal: controller.signal,
      onStdout: (chunk) => {
        if (chunk.includes('started')) {
          controller.abort()
        }
      }
    })

    expect(result).toMatchObject({ ok: false, start: { errorCode: 'provisionCancelled' } })
    expect(existsSync(join(userDataPath, 'destroyed'))).toBe(true)
    expect(listEphemeralVmRuntimes(userDataPath)).toEqual([])
  })
})
