import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { EphemeralVmRecipeResult } from '#shared/remote-runtime/ephemeral-vm-recipes/ephemeral-vm-recipes'
import type { EphemeralVmRecipeStartSuccess } from '#shared/remote-runtime/ephemeral-vm-recipes/ephemeral-vm-recipe-runner'
import { getEphemeralVmRuntimeBeforeSuspendStorePath } from '#shared/remote-runtime/ephemeral-vm-store/ephemeral-vm-runtime-feature-store'
import {
  listEphemeralVmRuntimes,
  updateEphemeralVmRuntimeStatus,
  upsertEphemeralVmRuntime
} from '#shared/remote-runtime/ephemeral-vm-store/ephemeral-vm-runtime-store'
import { removeTempDirs } from '#shared/testing/remove-temp-dirs.test-support'
import type { Store } from '../persistence/loading-store/store'
import { cleanupOwnedEphemeralVmRuntime } from './owned-runtime-cleanup'
import {
  beginEphemeralVmProvisioning,
  endEphemeralVmProvisioning,
  persistProvisionedEphemeralVmRuntime
} from './runtime-provisioning-persistence'
import { cleanupEphemeralVmRuntime } from './runtime-service'

const getRecipeContextMock = vi.hoisted(() => vi.fn())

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

  it('persists cleanup_failed rollback recovery for beforeSuspend-only recipes when sidecar persistence and destroy both fail', async () => {
    const repoPath = mkdtempSync(join(tmpdir(), 'orca-vm-recovery-repo-'))
    const destroyScript = join(repoPath, 'destroy-fail.mjs')
    writeFileSync(destroyScript, 'console.error("provider busy"); process.exit(1)\n')
    const destroyCommand = `${JSON.stringify(process.execPath)} ${JSON.stringify(destroyScript)}`
    const recipe = {
      id: 'dev',
      name: 'Dev',
      create: './create.sh',
      beforeSuspend: './before-suspend.sh',
      destroy: destroyCommand
    }
    const provisionArgs = {
      userDataPath,
      repoPath,
      recipe,
      now: 42
    }
    const writeAhead = beginEphemeralVmProvisioning(provisionArgs)
    writeAhead.launched = true
    const beforeSuspendPath = getEphemeralVmRuntimeBeforeSuspendStorePath(userDataPath)
    const unreadableSidecar = '{"version":2,"records":[{"id":"future"}]}'
    writeFileSync(beforeSuspendPath, unreadableSidecar)

    const recipeResult: EphemeralVmRecipeResult = {
      schemaVersion: 1,
      pairingCode: 'test-code',
      projectRoot: '/workspace',
      userData: { resourceId: 'vm-before-suspend-only' }
    }
    const start: EphemeralVmRecipeStartSuccess = {
      ok: true,
      context: { recipeId: recipe.id, instanceId: writeAhead.instanceId, repoPath },
      result: recipeResult,
      stdout: '',
      stderr: ''
    }

    try {
      await expect(
        persistProvisionedEphemeralVmRuntime(provisionArgs, start, writeAhead)
      ).rejects.toThrow('Could not preserve ephemeral VM runtime compatibility metadata.')
      expect(listEphemeralVmRuntimes(userDataPath)).toMatchObject([
        {
          id: writeAhead.instanceId,
          status: 'cleanup_failed',
          cleanupStatus: 'failed',
          cleanupLastAttemptAt: 42,
          cleanupLastError: 'Destroy exited with code 1.',
          recipeResult: { userData: { resourceId: 'vm-before-suspend-only' } }
        }
      ])
      expect(readFileSync(beforeSuspendPath, 'utf8')).toBe(unreadableSidecar)
    } finally {
      endEphemeralVmProvisioning(provisionArgs, writeAhead)
      await removeTempDirs([repoPath])
    }
  })
})
