import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { removeTempDirs } from '../../../shared/testing/remove-temp-dirs.test-support'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { KnownRuntimeEnvironment } from '../../../shared/remote-runtime/host-catalog/runtime-environments'
import { RuntimeHostStatusOwner } from '../../../shared/remote-runtime/host-status/runtime-host-status-owner'
import { runtimeHostConnectionStateForEntry } from '../../../shared/remote-runtime/host-status/runtime-host-connection-state'

const environments: KnownRuntimeEnvironment[] = []
const makeStatusOwner = async (_userDataPath: string, selector: string) => {
  const environment = environments.find((candidate) => candidate.id === selector)!
  const owner = new RuntimeHostStatusOwner({
    environmentId: environment.id,
    pairingRevision: environment.pairingRevision ?? environment.createdAt,
    request: vi.fn(),
    verified: vi.fn(),
    publish: vi.fn()
  })
  owner.dispose()
  return owner
}
const getRuntimeEnvironmentStatusOwner = vi.fn(makeStatusOwner)

vi.mock('../../../shared/remote-runtime/host-store/runtime-environment-store', () => ({
  listEnvironments: vi.fn(async () => environments)
}))
vi.mock('../runtime-environments/connections/runtime-environment-request-connections', () => ({
  getRuntimeEnvironmentStatusOwner
}))
vi.mock('../../../shared/app-lifecycle/app-environment', () => ({
  getAppEnvironment: () => ({ getPath: () => 'unused' })
}))
vi.mock('../../ssh/connection/ssh-user-disconnect', () => ({
  clearSshUserDisconnected: vi.fn(),
  clearSshUserDisconnectedForEnvironment: vi.fn(),
  isSshUserDisconnected: () => true,
  recordSshUserDisconnected: vi.fn()
}))

describe('holdLaunchReconnectOptOuts', () => {
  beforeEach(() => {
    environments.length = 0
    getRuntimeEnvironmentStatusOwner.mockReset()
    getRuntimeEnvironmentStatusOwner.mockImplementation(makeStatusOwner)
    vi.resetModules()
  })

  afterEach(async () => {
    vi.clearAllMocks()
    vi.restoreAllMocks()
  })

  it('publishes a disconnected status owner for an opted-out managed server', async () => {
    const userDataPath = mkdtempSync(join(tmpdir(), 'orca-launch-reconnect-'))
    try {
      environments.push({
        id: 'managed-host',
        name: 'Managed Host',
        createdAt: 1,
        updatedAt: 1,
        endpoints: [],
        preferredEndpointId: 'unused',
        sshAccess: {
          sshTargetId: 'target-1',
          sshTargetGeneration: 1,
          localPort: 41000,
          remotePort: 6768
        }
      } as KnownRuntimeEnvironment)

      const { holdLaunchReconnectOptOuts } = await import('./ssh-host-user-disconnect')
      await holdLaunchReconnectOptOuts(
        [{ id: 'target-1', label: 'Managed Host', reconnectOnLaunch: false }],
        userDataPath
      )

      expect(getRuntimeEnvironmentStatusOwner).toHaveBeenCalledWith(userDataPath, 'managed-host')
      const owner = await getRuntimeEnvironmentStatusOwner.mock.results[0].value
      const snapshot = owner.read()
      expect(runtimeHostConnectionStateForEntry({ status: snapshot.status, snapshot })).toBe(
        'disconnected'
      )
    } finally {
      await removeTempDirs([userDataPath])
    }
  })

  it('continues holding other opt-outs when one status lookup fails', async () => {
    const userDataPath = mkdtempSync(join(tmpdir(), 'orca-launch-reconnect-'))
    try {
      environments.push(
        {
          id: 'broken-host',
          name: 'Broken Host',
          createdAt: 1,
          updatedAt: 1,
          endpoints: [],
          preferredEndpointId: 'unused',
          sshAccess: {
            sshTargetId: 'target-1',
            sshTargetGeneration: 1,
            localPort: 41000,
            remotePort: 6768
          }
        } as KnownRuntimeEnvironment,
        {
          id: 'healthy-host',
          name: 'Healthy Host',
          createdAt: 1,
          updatedAt: 1,
          endpoints: [],
          preferredEndpointId: 'unused',
          sshAccess: {
            sshTargetId: 'target-2',
            sshTargetGeneration: 1,
            localPort: 41001,
            remotePort: 6768
          }
        } as KnownRuntimeEnvironment
      )
      getRuntimeEnvironmentStatusOwner.mockRejectedValueOnce(new Error('lookup failed'))
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
      const { holdLaunchReconnectOptOuts } = await import('./ssh-host-user-disconnect')

      await expect(
        holdLaunchReconnectOptOuts(
          [
            { id: 'target-1', label: 'Broken Host', reconnectOnLaunch: false },
            { id: 'target-2', label: 'Healthy Host', reconnectOnLaunch: false }
          ],
          userDataPath
        )
      ).resolves.toBeUndefined()

      expect(getRuntimeEnvironmentStatusOwner).toHaveBeenCalledWith(userDataPath, 'broken-host')
      expect(getRuntimeEnvironmentStatusOwner).toHaveBeenCalledWith(userDataPath, 'healthy-host')
      const owner = await getRuntimeEnvironmentStatusOwner.mock.results[1].value
      const snapshot = owner.read()
      expect(runtimeHostConnectionStateForEntry({ status: snapshot.status, snapshot })).toBe(
        'disconnected'
      )
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('broken-host'), expect.any(Error))
    } finally {
      await removeTempDirs([userDataPath])
    }
  })
})
