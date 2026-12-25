import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { OrcadDeployOptions } from '../install/orcad-remote-deploy'
import {
  clearSshUserDisconnected,
  recordSshUserDisconnected
} from '../../ssh/connection/ssh-user-disconnect'
import { managedOrcadDisconnectRevision } from './orcad-managed-update-disconnect'
import {
  currentOrcadUpdateTransportRepair,
  finishOrcadUpdateTransportRepair,
  type OrcadUpdateTransportInvalidation
} from './orcad-update-transport-repair'
import type { OrcadRemoteContext } from '../install/orcad-remote-context'
import { advanceRuntimeEnvironmentTransportGeneration } from '../../ipc/runtime-environments/connections/runtime-environment-transport-generation'

const mocks = vi.hoisted(() => ({
  deployOrcad: vi.fn(),
  rebuildOrcadManagedTunnel: vi.fn(),
  withManagedOrcadLifecycle: vi.fn(),
  resolveLinkedOrcadContext: vi.fn(),
  readOrcadActivationRecord: vi.fn(),
  readOrcadActivationTransaction: vi.fn(),
  execCommand: vi.fn(),
  spawnProcess: vi.fn(),
  listConfirmedRunningWslDistros: vi.fn(),
  readWslDistroRunningState: vi.fn()
}))

vi.mock('@orca/process-host', () => ({ spawnProcess: mocks.spawnProcess }))
vi.mock('../../ssh/remote-exec/remote-exec-command', () => ({ execCommand: mocks.execCommand }))
vi.mock('../../wsl/discovery/wsl-background-distro-gate', () => ({
  listConfirmedRunningWslDistros: mocks.listConfirmedRunningWslDistros,
  readWslDistroRunningState: mocks.readWslDistroRunningState
}))
// Unfenced probe output keeps this test independent of the fence's nonce markers.
vi.mock('../../../shared/shell/launch/posix-stdout-fence', () => ({
  buildPosixStdoutFence: (command: string) => ({ command, readStdout: (out: string) => out })
}))
vi.mock('../install/orcad-remote-deploy', () => ({ deployOrcad: mocks.deployOrcad }))
vi.mock('../../../shared/app-lifecycle/app-environment', () => ({
  getAppEnvironment: () => ({ getVersion: () => '1.0.0' })
}))
vi.mock(
  '../../../shared/remote-runtime/host-catalog/runtime-environments',
  async (importOriginal) => ({
    ...(await importOriginal<object>()),
    redactRuntimeEnvironment: (environment: unknown) => environment
  })
)
vi.mock('../../orcad/artifact-slots/orcad-artifact-materializer', () => ({
  materializeOrcadArtifact: vi.fn()
}))
vi.mock('./orcad-already-active-wake', () => ({ wakeAlreadyActiveOrcad: async () => false }))
vi.mock('./orcad-managed-update-deferrals', () => ({
  clearManagedOrcadUpdateDeferral: vi.fn(),
  recordManagedOrcadUpdateDeferral: vi.fn()
}))
vi.mock('./orcad-managed-runtime-context', () => ({
  isForceableOrcadDeferral: () => false,
  managedOrcadSlot: () => ({}),
  probeManagedOrcadReadiness: async () => ({ ready: true }),
  resolveLinkedOrcadContext: mocks.resolveLinkedOrcadContext
}))
vi.mock('./orcad-managed-version-gc', () => ({
  pruneManagedOrcadVersions: vi.fn(),
  pruneSupersededOrcadCandidates: vi.fn()
}))
vi.mock('./orcad-managed-update-failure-memory', () => ({
  clearOrcadUpdateFailedThisLaunch: vi.fn()
}))
vi.mock('./orcad-terminal-census-client', () => ({ collectManagedTerminalCensus: vi.fn() }))
vi.mock('../activation/orcad-fenced-stop', () => ({
  updateTerminalCounts: () => ({ countFirst: async () => ({}) })
}))
vi.mock('./orcad-maintenance-pairing-refresh', () => ({
  refreshMaintainedOrcadPairing: async () => ({ id: 'env-1', orcadDeployment: sshDeployment })
}))
vi.mock('#shared/remote-runtime/host-store/runtime-environment-store', async (original) => ({
  ...(await original<object>()),
  resolveEnvironment: async () => ({
    id: 'env-1',
    pairingRevision: 2,
    orcadDeployment: sshDeployment
  })
}))
vi.mock('../activation/orcad-activation-record-store', async (original) => ({
  ...(await original<object>()),
  readOrcadActivationRecord: mocks.readOrcadActivationRecord
}))
vi.mock('../activation/orcad-activation-transaction-store', async (original) => ({
  ...(await original<object>()),
  readOrcadActivationTransaction: mocks.readOrcadActivationTransaction
}))
vi.mock('./orcad-managed-lifecycle', () => ({
  withManagedOrcadLifecycle: mocks.withManagedOrcadLifecycle,
  followLaunchedServerPort: vi.fn()
}))

vi.mock('./orcad-managed-tunnel', () => ({
  rebuildOrcadManagedTunnel: mocks.rebuildOrcadManagedTunnel
}))

import { runManagedOrcadUpdate, updateManagedOrcadEnvironment } from './orcad-runtime-maintenance'

const WSL_PROBE =
  '5.15.0-microsoft-standard-WSL2\n0d9a2c84-3a1f-4f0e-9b7e-2c5d6e7f8a9b\npid:[4026531836]\n'

// Release is stdin EOF; the real hold script exits on it.
function fakeHoldChild() {
  const child = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    kill: vi.fn()
  })
  child.stdin.on('finish', () => {
    child.emit('exit', 0, null)
    child.emit('close', 0, null)
  })
  child.stdin.resume()
  setImmediate(() => child.stdout.write('ORCA_WSL_SSH_UPGRADE_READY\n'))
  return child
}

type TargetOverrides = { jumpHost?: string; proxyCommand?: string }

function contextFor(host: string, overrides: TargetOverrides): OrcadRemoteContext {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: runManagedOrcadUpdate reads only these fields once its collaborators are mocked.
  return {
    activationRecord: {},
    serverTarget: {},
    connection: {},
    host: { os: 'linux' },
    remoteHome: '/home/u',
    target: { id: 't1', label: 'WSL', host, port: 22, username: 'u', ...overrides },
    userDataDir: '/home/u/.orca'
  } as unknown as OrcadRemoteContext
}

const sshDeployment = { sshTargetId: 't1', sshTargetGeneration: 1, remotePort: 1 }

function runUpdate(
  host: string,
  overrides: TargetOverrides = {},
  signal?: AbortSignal,
  invalidateTransport?: OrcadUpdateTransportInvalidation,
  offerId?: string
) {
  const managed = { environment: { id: 'env-1', pairingRevision: 1 }, deployment: sshDeployment }
  return runManagedOrcadUpdate(
    '/tmp/user-data',
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: this fixture supplies the pairing and SSH binding used by maintenance.
    managed as unknown as Parameters<typeof runManagedOrcadUpdate>[1],
    contextFor(host, overrides),
    { localOrcadDir: '/tmp/orcad', signal, invalidateTransport, offerId }
  )
}

describe('runManagedOrcadUpdate WSL keep-alive', () => {
  const platform = process.platform
  let child: ReturnType<typeof fakeHoldChild> | undefined

  beforeEach(() => {
    Object.defineProperty(process, 'platform', { value: 'win32' })
    child = undefined
    mocks.execCommand.mockResolvedValue(WSL_PROBE)
    mocks.listConfirmedRunningWslDistros.mockResolvedValue(['Ubuntu'])
    mocks.readWslDistroRunningState.mockResolvedValue('running')
    mocks.spawnProcess.mockImplementation(() => (child = fakeHoldChild()))
    mocks.readOrcadActivationRecord.mockResolvedValue({ active: 'v2' })
  })

  afterEach(() => {
    Object.defineProperty(process, 'platform', { value: platform })
    vi.clearAllMocks()
  })

  it.each(['target replaced', 'disconnected and reconnected'])(
    'rejects a queued offer after the host %s',
    async (change) => {
      const offer = {
        offerId: 'checked-offer',
        sshTargetId: 't1',
        sshTargetGeneration: 1,
        pairingRevision: 1,
        disconnectRevision: managedOrcadDisconnectRevision('env-1', 't1'),
        incumbentVersion: 'v1'
      }
      mocks.withManagedOrcadLifecycle.mockImplementation(async (_path, _selector, work) => {
        if (change === 'disconnected and reconnected') {
          recordSshUserDisconnected('t1')
          clearSshUserDisconnected('t1')
        }
        return work({
          environment: { id: 'env-1', pairingRevision: 1 },
          deployment: {
            sshTargetId: 't1',
            sshTargetGeneration: change === 'target replaced' ? 2 : 1
          }
        })
      })
      mocks.resolveLinkedOrcadContext.mockRejectedValue(new Error('reached host discovery'))
      await expect(
        updateManagedOrcadEnvironment('/tmp/user-data', { selector: 'env-1', offer })
      ).rejects.toThrow(change === 'target replaced' ? 'server changed' : 'server was disconnected')
      expect(mocks.resolveLinkedOrcadContext).not.toHaveBeenCalled()
    }
  )

  it('retires stale transport and retries only the committed repair after the local pairing moved', async () => {
    mocks.deployOrcad.mockImplementationOnce(async (options: OrcadDeployOptions) => {
      options.beforeActivationPublish?.('v2')
      throw new Error('Lost the active record write reply.')
    })
    mocks.deployOrcad.mockResolvedValueOnce({ outcome: 'already-active', fullVersion: 'v2' })
    mocks.rebuildOrcadManagedTunnel.mockImplementationOnce(async (_path, _id, repair) => {
      advanceRuntimeEnvironmentTransportGeneration('env-1')
      repair.check()
      throw new Error('Could not rebuild forwarding.')
    })
    const retire = vi.fn(() => {
      advanceRuntimeEnvironmentTransportGeneration('env-1')
    })
    const invalidateTransport = vi.fn<OrcadUpdateTransportInvalidation>((_id, progress) => {
      if (!progress?.clientsRetired) {
        retire()
        progress?.markClientsRetired()
        throw new Error('Could not reactivate status.')
      }
    })
    const offer = {
      ...sshDeployment,
      offerId: 'original-offer',
      pairingRevision: 1,
      disconnectRevision: managedOrcadDisconnectRevision('env-1', sshDeployment.sshTargetId),
      incumbentVersion: 'v1'
    }
    const update = () =>
      runUpdate('build-box.example.com', {}, undefined, invalidateTransport, offer.offerId)
    try {
      await expect(update()).rejects.toThrow('Lost the active record write reply.')
      await expect(update()).resolves.toMatchObject({
        outcome: 'already-current',
        activeVersion: 'v2',
        forwardingRepairPending: expect.stringContaining('Could not rebuild forwarding.')
      })
      expect(invalidateTransport).toHaveBeenCalledOnce()
      let pairingRevision = 1
      mocks.withManagedOrcadLifecycle.mockImplementation(async (_path, _selector, run) =>
        run({
          environment: { id: 'env-1', pairingRevision },
          deployment: sshDeployment
        })
      )
      mocks.resolveLinkedOrcadContext.mockResolvedValue({})
      mocks.readOrcadActivationRecord
        .mockResolvedValueOnce({ active: 'v1' })
        .mockResolvedValueOnce({ active: 'v3' })
        .mockResolvedValueOnce({ active: 'v2' })
        .mockResolvedValueOnce({ active: 'v3' })
        .mockResolvedValueOnce({ active: 'v3' })
        .mockResolvedValueOnce({ active: 'v2' })
        .mockResolvedValueOnce({ active: 'v2' })
      mocks.readOrcadActivationTransaction.mockResolvedValue(null).mockResolvedValueOnce({
        operation: 'activate',
        phase: 'candidate-ready',
        candidateVersion: 'v2'
      })
      const retry = (repairVersion?: string) =>
        updateManagedOrcadEnvironment('/tmp/user-data', {
          selector: 'env-1',
          offer: { ...offer, repairVersion },
          invalidateTransport
        })
      await expect(retry()).rejects.toThrow('use Recover on the server')
      await expect(retry('v2')).rejects.toThrow('The server changed.')
      await expect(retry()).rejects.toThrow('The server changed.')
      await expect(retry()).rejects.toThrow('The server changed.')
      pairingRevision = 2
      await expect(retry()).resolves.toMatchObject({
        outcome: 'already-current',
        activeVersion: 'v2',
        environment: { pairingRevision: 2 }
      })
      expect(mocks.rebuildOrcadManagedTunnel).toHaveBeenCalledTimes(3)
      expect(mocks.deployOrcad).toHaveBeenCalledTimes(2)
      expect(retire).toHaveBeenCalledOnce()
    } finally {
      mocks.resolveLinkedOrcadContext.mockReset()
      mocks.readOrcadActivationTransaction.mockReset()
      mocks.withManagedOrcadLifecycle.mockReset()
      const repair = currentOrcadUpdateTransportRepair(
        '/tmp/user-data',
        'env-1',
        sshDeployment,
        'v2'
      )
      if (repair) {
        finishOrcadUpdateTransportRepair('/tmp/user-data', 'env-1', repair)
      }
    }
  })

  it('keeps the original repair pending if the host changes builds before the update returns', async () => {
    mocks.deployOrcad.mockImplementationOnce(async (options: OrcadDeployOptions) => {
      options.beforeActivationPublish?.('v2')
      return { outcome: 'installed-and-activated', fullVersion: 'v2' }
    })
    mocks.readOrcadActivationRecord.mockResolvedValueOnce({ active: 'v3' })
    const offerId = 'superseded-deploy'
    try {
      await expect(
        runUpdate('build-box.example.com', {}, undefined, () => {}, offerId)
      ).rejects.toThrow('The server changed.')
      expect(
        currentOrcadUpdateTransportRepair('/tmp/user-data', 'env-1', sshDeployment, 'v2')
      ).toMatchObject({ offerId })
    } finally {
      const repair = currentOrcadUpdateTransportRepair(
        '/tmp/user-data',
        'env-1',
        sshDeployment,
        'v2'
      )
      if (repair) {
        finishOrcadUpdateTransportRepair('/tmp/user-data', 'env-1', repair)
      }
    }
  })

  it('holds a loopback WSL distro for the deploy and releases it afterwards', async () => {
    let heldDuringDeploy = false
    mocks.deployOrcad.mockImplementation(async () => {
      heldDuringDeploy = child !== undefined && !child.stdin.writableEnded
      return { outcome: 'already-active', fullVersion: 'v2' }
    })

    await expect(runUpdate('localhost')).resolves.toMatchObject({ outcome: 'already-current' })

    expect(mocks.spawnProcess).toHaveBeenCalledTimes(1)
    expect(heldDuringDeploy).toBe(true)
    expect(child?.stdin.writableEnded).toBe(true)
  })

  it('releases the hold when the deploy fails', async () => {
    mocks.deployOrcad.mockRejectedValue(new Error('connection closed'))

    await expect(runUpdate('127.0.0.1')).rejects.toThrow('connection closed')

    expect(child?.stdin.writableEnded).toBe(true)
  })

  it('does not probe or hold WSL for a non-loopback host', async () => {
    mocks.deployOrcad.mockResolvedValue({ outcome: 'already-active', fullVersion: 'v2' })

    await expect(runUpdate('build-box.example.com')).resolves.toMatchObject({
      outcome: 'already-current'
    })

    expect(mocks.execCommand).not.toHaveBeenCalled()
    expect(mocks.spawnProcess).not.toHaveBeenCalled()
  })

  it.each([
    ['a non-Windows desktop', 'linux', {}],
    ['a jump host', 'win32', { jumpHost: 'bastion' }],
    ['a proxy command', 'win32', { proxyCommand: 'nc %h %p' }]
  ] as const)('does not probe or hold WSL through %s', async (_name, os, overrides) => {
    Object.defineProperty(process, 'platform', { value: os })
    mocks.deployOrcad.mockResolvedValue({ outcome: 'already-active', fullVersion: 'v2' })

    await expect(runUpdate('localhost', overrides)).resolves.toMatchObject({
      outcome: 'already-current'
    })

    expect(mocks.execCommand).not.toHaveBeenCalled()
    expect(mocks.spawnProcess).not.toHaveBeenCalled()
  })

  it('still updates when the hold cannot be started', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    mocks.spawnProcess.mockImplementation(() => {
      throw new Error('spawn EPERM')
    })
    mocks.deployOrcad.mockResolvedValue({ outcome: 'already-active', fullVersion: 'v2' })

    await expect(runUpdate('localhost')).resolves.toMatchObject({ outcome: 'already-current' })

    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('could not keep WSL'),
      expect.anything()
    )
    warn.mockRestore()
  })

  it('fails the update when the user cancels while the hold starts', async () => {
    const cancel = new AbortController()
    mocks.execCommand.mockImplementation(async () => {
      cancel.abort(new Error('canceled'))
      throw new Error('aborted')
    })

    await expect(runUpdate('localhost', {}, cancel.signal)).rejects.toThrow('canceled')

    expect(mocks.deployOrcad).not.toHaveBeenCalled()
  })
})
