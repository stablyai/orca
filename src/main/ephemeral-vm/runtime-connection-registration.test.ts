// @orca-isolated-worker
import '../../shared/remote-runtime/host-store/environment-store-worker-test-fixture'
import { cpSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import {
  listEphemeralVmRuntimes,
  upsertEphemeralVmRuntime
} from '../../shared/remote-runtime/ephemeral-vm-store/ephemeral-vm-runtime-store'
import * as hostStore from '../../shared/remote-runtime/host-store/runtime-environment-store'
import { encodePairingOffer } from '../../shared/remote-runtime/pairing/pairing'
import { removeTempDirs } from '../../shared/testing/remove-temp-dirs.test-support'
import { registerProvisionedVmConnection } from './runtime-connection-registration'
import { releaseEphemeralVmRuntimeEnvironments } from './runtime-environment-release'
import { reconcileInterruptedEphemeralVmProvisionsOnStartup } from './runtime-provisioning-persistence'

vi.mock('electron', () => ({ ipcMain: {} }))

it('can release a pairing registered just before a crash without removing another VM', async () => {
  const userDataPath = mkdtempSync(join(tmpdir(), 'orca-vm-register-'))
  const restartedPath = mkdtempSync(join(tmpdir(), 'orca-vm-restart-'))
  const pairingCode = (key: number) =>
    encodePairingOffer({
      v: 2,
      endpoint: 'ws://127.0.0.1:8123',
      publicKeyB64: Buffer.alloc(32, key).toString('base64'),
      deviceToken: 'test-token'
    })
  try {
    const addEnvironment = hostStore.addEnvironmentFromPairingCode
    const other = await addEnvironment(userDataPath, {
      name: 'Another VM',
      pairingCode: pairingCode(3),
      source: 'ephemeral-vm'
    })
    const runtime = upsertEphemeralVmRuntime(userDataPath, {
      id: 'creating-vm',
      recipeId: 'recipe',
      status: 'running',
      cleanupStatus: 'not_started',
      connectionMode: 'orca-server',
      createdAt: 1,
      updatedAt: 1,
      recipeResult: { schemaVersion: 1, pairingCode: pairingCode(4), projectRoot: '/test' }
    })
    const save = vi
      .spyOn(hostStore, 'addEnvironmentFromPairingCode')
      .mockImplementationOnce(async (...args) => {
        const environment = await addEnvironment(...args)
        // A fresh profile copy captures what a restart would see before the caller can commit.
        cpSync(userDataPath, restartedPath, { recursive: true })
        return environment
      })
    const connection = await registerProvisionedVmConnection({
      userDataPath,
      runtime,
      repoName: 'Repo'
    })
    expect(connection.connectionType).toBe('orca-server')
    if (connection.connectionType !== 'orca-server') {
      throw new Error('Expected a paired connection')
    }

    await reconcileInterruptedEphemeralVmProvisionsOnStartup(restartedPath)
    const [interrupted] = listEphemeralVmRuntimes(restartedPath)
    expect(interrupted).toMatchObject({
      status: 'failed',
      runtimeEnvironmentId: connection.environment.id
    })
    await releaseEphemeralVmRuntimeEnvironments(restartedPath, interrupted, () => undefined)
    expect((await hostStore.listEnvironments(restartedPath)).map(({ id }) => id)).toEqual([
      other.id
    ])
    save.mockRestore()
  } finally {
    vi.restoreAllMocks()
    removeTempDirs([userDataPath, restartedPath])
  }
})
