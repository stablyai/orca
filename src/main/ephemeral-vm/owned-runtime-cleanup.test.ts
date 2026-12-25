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
import { ShellRecipeDriver } from '../environment-providers/shell-recipe-driver'
import { cleanupOwnedEphemeralVmRuntime } from './owned-runtime-cleanup'
import { cleanupEphemeralVmRuntime, suspendEphemeralVmRuntime } from './runtime-service'
import { stopEphemeralVmRuntimeCleanup } from './runtime-cleanup-control'
import { attachEphemeralVmRuntimeToWorkspace } from './runtime-attachment'
import {
  mutateEphemeralVmRuntime,
  writeEphemeralVmRuntimeStatus
} from '../../shared/remote-runtime/ephemeral-vm-store/ephemeral-vm-runtime-store-mutations'
import { addEnvironmentFromPairingCode } from '../../shared/remote-runtime/host-store/runtime-environment-store'
import { encodePairingOffer } from '../../shared/remote-runtime/pairing/pairing'

const getRecipeContextMock = vi.hoisted(() => vi.fn())
const retireEnvironment = vi.hoisted(() => vi.fn())

vi.mock('electron', () => ({ ipcMain: {} }))
vi.mock('../ipc/ephemeral-vm/ephemeral-vm-recipe-context', () => ({
  getRuntimeRecipeContext: getRecipeContextMock
}))
vi.mock('../ipc/runtime-environments/catalog/runtime-environment-removal-cleanup', () => ({
  retireRemovedRuntimeEnvironment: retireEnvironment
}))

describe('ephemeral VM cleanup', () => {
  let userDataPath: string
  const runtimeId = 'rt-1'

  beforeEach(() => {
    userDataPath = mkdtempSync(join(tmpdir(), 'orca-vm-cleanup-'))
  })
  afterEach(() => {
    vi.restoreAllMocks()
    removeTempDirs([userDataPath])
  })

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

  it('refuses a second cleanup owner while the destroyed VM connection is still retiring', async () => {
    seed({ destroy: 'destroy' })
    const environment = await addEnvironmentFromPairingCode(userDataPath, {
      name: 'VM',
      pairingCode: encodePairingOffer({
        v: 2,
        endpoint: 'ws://127.0.0.1:8123',
        publicKeyB64: Buffer.alloc(32, 7).toString('base64'),
        deviceToken: 'test-token'
      })
    })
    updateEphemeralVmRuntimeStatus(userDataPath, runtimeId, {
      status: 'cleaned',
      cleanupStatus: 'succeeded',
      runtimeEnvironmentId: environment.id,
      workspaceId: 'owner'
    })
    const started = Promise.withResolvers<void>()
    const finish = Promise.withResolvers<void>()
    retireEnvironment.mockImplementationOnce(() => {
      started.resolve()
      return finish.promise
    })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Retirement is paused at the desktop boundary.
    const unusedStore = {} as Store
    const cleanup = cleanupOwnedEphemeralVmRuntime(unusedStore, userDataPath, runtimeId, {
      workspaceId: 'owner',
      pairingRevision: environment.pairingRevision ?? environment.createdAt
    })
    await Promise.race([
      started.promise,
      cleanup.then((runtime) => {
        throw new Error(`VM cleanup ended before retirement: ${runtime.cleanupLastError}`)
      })
    ])
    try {
      await expect(
        cleanupOwnedEphemeralVmRuntime(unusedStore, userDataPath, runtimeId, {
          workspaceId: 'owner',
          pairingRevision: null
        })
      ).rejects.toThrow('already checking a different owner')
    } finally {
      finish.resolve()
      await cleanup
    }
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

  it('repairs interrupted cleanup before allowing another cleanup attempt', async () => {
    const args = seed({ destroyDisabled: true })
    await writeEphemeralVmRuntimeStatus(userDataPath, runtimeId, {
      status: 'cleanup_pending',
      cleanupStatus: 'running'
    })
    const stopped = stopEphemeralVmRuntimeCleanup(args)
    await expect(cleanupEphemeralVmRuntime(args)).rejects.toThrow(
      'lifecycle operation is in progress'
    )
    await expect(stopped).resolves.toMatchObject({ status: 'cleanup_failed' })
    await expect(cleanupEphemeralVmRuntime(args)).resolves.toMatchObject({
      ok: true,
      runtime: { status: 'cleaned' }
    })
  })

  it('does not overwrite a completed cleanup with a late suspend result', async () => {
    const args = seed({ destroyDisabled: true })
    const started = Promise.withResolvers<void>()
    const finish = Promise.withResolvers<Awaited<ReturnType<ShellRecipeDriver['runSuspend']>>>()
    vi.spyOn(ShellRecipeDriver.prototype, 'runSuspend').mockImplementation(() => {
      started.resolve()
      return finish.promise
    })
    const suspending = suspendEphemeralVmRuntime(args)
    await started.promise
    await cleanupEphemeralVmRuntime(args)
    finish.resolve({ ok: true, skipped: true, stdout: '', stderr: '', exitCode: 0, signal: null })
    await expect(suspending).rejects.toThrow('changed before updating')
    expect(listEphemeralVmRuntimes(userDataPath)[0]).toMatchObject({
      status: 'cleaned',
      cleanupStatus: 'disabled'
    })
  })
})
