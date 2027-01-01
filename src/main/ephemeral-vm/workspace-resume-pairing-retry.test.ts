import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { removeTempDirs } from '../../shared/testing/remove-temp-dirs.test-support'
import {
  listEphemeralVmRuntimes,
  updateEphemeralVmRuntimeStatus,
  upsertEphemeralVmRuntime
} from '../../shared/remote-runtime/ephemeral-vm-store/ephemeral-vm-runtime-store'
import { isEphemeralVmSuspended } from '../../shared/remote-runtime/ephemeral-vm-store/ephemeral-vm-environment-sleep'
import type { EphemeralVmRuntimeRecord } from '../../shared/remote-runtime/ephemeral-vm-store/ephemeral-vm-runtimes'
import type { Store } from '../persistence/loading-store/store'

const mocks = vi.hoisted(() => ({
  userDataPath: '',
  resumeRuntime: vi.fn(),
  applyPairing: vi.fn(),
  getRecipeContext: vi.fn(),
  noteWakePairing: vi.fn(),
  reconnectControl: vi.fn(),
  refreshStatus: vi.fn(async () => {})
}))

vi.mock('#shared/app-lifecycle/app-environment', () => ({
  getAppEnvironment: () => ({ getPath: () => mocks.userDataPath })
}))
vi.mock('./runtime-service', () => ({
  resumeEphemeralVmRuntime: mocks.resumeRuntime
}))
vi.mock('./runtime-resume-pairing', () => ({
  applyResumedRuntimePairing: mocks.applyPairing
}))
vi.mock('../ipc/ephemeral-vm/ephemeral-vm-recipe-context', () => ({
  getRuntimeRecipeContext: mocks.getRecipeContext
}))
vi.mock('./recipe-vm-wake-pairings', () => ({
  noteRecipeVmWakePairing: mocks.noteWakePairing
}))
vi.mock('../runtime/environments/saved-runtime-environments', () => ({
  invalidateRuntimeEnvironmentTransport: vi.fn()
}))
vi.mock('../runtime/environments/connections/runtime-environment-request-connections', () => ({
  getRemoteRuntimeSharedControlDiagnostics: () => undefined,
  getRuntimeEnvironmentStatusOwner: async () => ({ refresh: mocks.refreshStatus }),
  reconnectRemoteRuntimeSharedControlConnection: mocks.reconnectControl
}))
vi.mock('../runtime/environments/status/runtime-environment-contact-loss', () => ({
  clearRuntimeEnvironmentContactLoss: vi.fn(),
  isRuntimeEnvironmentContactLost: () => false
}))
vi.mock('../runtime/environments/connectivity/runtime-environment-manual-disconnect', () => ({
  isRuntimeEnvironmentManuallyDisconnected: () => false
}))
vi.mock('../ssh/targets/ssh-target-registry', () => ({
  getRegisteredSshState: () => undefined,
  getSshConnectionManager: () => null
}))

import { resumeEphemeralVmWorkspace } from './workspace-resume'

const WAKE_REQUEST = { sshHeld: false, sshUserDisconnects: 0 }
const FAKE_STORE = {} as Store

function orcaServerResult(
  pairingCode: string
): NonNullable<EphemeralVmRuntimeRecord['recipeResult']> {
  return {
    schemaVersion: 1,
    connection: {
      type: 'orca-server',
      projectRoot: '/workspace/app',
      pairingCode
    },
    userData: { vmId: 'vm-1' }
  }
}

function seedRuntime(overrides: Partial<EphemeralVmRuntimeRecord> = {}): EphemeralVmRuntimeRecord {
  const record: EphemeralVmRuntimeRecord = {
    id: 'rt-1',
    recipeId: 'recipe-1',
    repoId: 'repo-1',
    workspaceId: 'ws-1',
    connectionMode: 'orca-server',
    runtimeEnvironmentId: 'env-1',
    status: 'suspended',
    cleanupStatus: 'not_started',
    createdAt: 1_000,
    updatedAt: 1_000,
    recipeResult: orcaServerResult('old-code'),
    ...overrides
  }
  upsertEphemeralVmRuntime(mocks.userDataPath, record)
  return record
}

describe('resumeEphemeralVmWorkspace pairing retry', () => {
  const tempDirs: string[] = []

  beforeEach(() => {
    mocks.userDataPath = mkdtempSync(join(tmpdir(), 'orca-vm-pairing-retry-'))
    tempDirs.push(mocks.userDataPath)
    vi.clearAllMocks()
    mocks.applyPairing.mockReset()
    mocks.resumeRuntime.mockReset()
    mocks.getRecipeContext.mockResolvedValue({
      repoPath: '/repo',
      recipe: { id: 'recipe-1', name: 'VM', create: './create.sh', resume: './resume.sh' }
    })
  })

  afterEach(async () => {
    await removeTempDirs(tempDirs.splice(0))
  })

  it('persists pairing failure and retries pairing without re-running resume on next wake', async () => {
    seedRuntime()
    mocks.resumeRuntime.mockImplementation(async () => {
      const updated = updateEphemeralVmRuntimeStatus(mocks.userDataPath, 'rt-1', {
        status: 'running',
        lifecycleLastError: null,
        resumePairingPending: true,
        recipeResult: orcaServerResult('fresh-code')
      })
      return { ok: true, runtime: updated, skipped: false }
    })
    mocks.applyPairing.mockRejectedValueOnce(new Error('Store write failed'))

    await expect(resumeEphemeralVmWorkspace(FAKE_STORE, 'ws-1', WAKE_REQUEST)).rejects.toThrow(
      'Store write failed'
    )

    const afterFail = listEphemeralVmRuntimes(mocks.userDataPath)[0]
    expect(afterFail.status).toBe('resume_failed')
    expect(afterFail.lifecycleLastError).toBe('Store write failed')
    expect(afterFail.resumePairingPending).toBe(true)
    expect(isEphemeralVmSuspended(afterFail)).toBe(true)
    expect(mocks.resumeRuntime).toHaveBeenCalledTimes(1)

    mocks.applyPairing.mockResolvedValueOnce({
      environment: { id: 'env-1', pairingRevision: 3, createdAt: 1_000 },
      reusedPairing: false,
      endpointChanged: true
    })

    const recovered = await resumeEphemeralVmWorkspace(FAKE_STORE, 'ws-1', WAKE_REQUEST)
    expect(recovered?.status).toBe('running')
    expect(recovered?.lifecycleLastError).toBeUndefined()
    expect(recovered?.resumePairingPending).toBeUndefined()
    expect(mocks.resumeRuntime).toHaveBeenCalledTimes(1)
    expect(mocks.applyPairing).toHaveBeenCalledTimes(2)
    expect(mocks.applyPairing).toHaveBeenLastCalledWith(
      expect.objectContaining({ environmentId: 'env-1', pairingCode: 'fresh-code' })
    )
    expect(mocks.noteWakePairing).toHaveBeenCalledWith('env-1', 3, true)
  })

  it('records resume_failed without pending pairing when resume omits pairingCode', async () => {
    seedRuntime()
    mocks.resumeRuntime.mockImplementation(async () => {
      const updated = updateEphemeralVmRuntimeStatus(mocks.userDataPath, 'rt-1', {
        status: 'running',
        lifecycleLastError: null,
        resumePairingPending: null
      })
      return {
        ok: true,
        runtime: {
          ...updated,
          recipeResult: {
            schemaVersion: 1,
            connection: { type: 'orca-server', projectRoot: '/workspace/app' },
            userData: { vmId: 'vm-1' }
          } as unknown as EphemeralVmRuntimeRecord['recipeResult']
        },
        skipped: false
      }
    })

    await expect(resumeEphemeralVmWorkspace(FAKE_STORE, 'ws-1', WAKE_REQUEST)).rejects.toThrow(
      'Resume result did not include an Orca Server pairing code.'
    )

    const afterFail = listEphemeralVmRuntimes(mocks.userDataPath)[0]
    expect(afterFail.status).toBe('resume_failed')
    expect(afterFail.lifecycleLastError).toBe(
      'Resume result did not include an Orca Server pairing code.'
    )
    expect(afterFail.resumePairingPending).toBeUndefined()
  })

  it('repairs pairing on a running record left with resumePairingPending after a crash', async () => {
    const seeded = seedRuntime({
      status: 'running',
      resumePairingPending: true,
      recipeResult: orcaServerResult('saved-code')
    })
    expect(isEphemeralVmSuspended(seeded)).toBe(true)

    mocks.applyPairing.mockResolvedValueOnce({
      environment: { id: 'env-1', pairingRevision: 4, createdAt: 1_000 },
      reusedPairing: true,
      endpointChanged: false
    })

    const recovered = await resumeEphemeralVmWorkspace(FAKE_STORE, 'ws-1', WAKE_REQUEST)
    expect(recovered?.status).toBe('running')
    expect(recovered?.resumePairingPending).toBeUndefined()
    expect(mocks.resumeRuntime).not.toHaveBeenCalled()
    expect(mocks.applyPairing).toHaveBeenCalledWith(
      expect.objectContaining({ environmentId: 'env-1', pairingCode: 'saved-code' })
    )
  })
})
