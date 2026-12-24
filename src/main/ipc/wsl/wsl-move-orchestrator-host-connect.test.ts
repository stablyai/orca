// @orca-isolated-worker -- vi.mock replaces the host records the service reads and writes.
// The real host service answers a waiting move's own check, with its saves and reads held open.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { wslMoveJournalKey } from '../../../shared/wsl-move/wsl-move-cutover'
import {
  blocker,
  fakePorts,
  ready
} from '../../persistence/moving-wsl-projects/orchestration/wsl-move-orchestrator.test-support'
import { WslMoveOrchestrator } from '../../persistence/moving-wsl-projects/wsl-move-orchestrator'
import type * as ConnectionRecord from '../../wsl/host-lifecycle/wsl-host-connection-record'
import type { WslHostConnector } from '../../wsl/host-lifecycle/wsl-host-connector-contract'
import { WslHostService } from '../../wsl/host-lifecycle/wsl-host-service'
import { setWslHostService } from '../../wsl/host-lifecycle/wsl-host-service-instance'
import { defaultWslOrcadEnvironmentId } from '../../wsl/orcad/wsl-orcad-deploy'
import {
  clearRuntimeEnvironmentManualDisconnect,
  markRuntimeEnvironmentManuallyDisconnected
} from '../runtime-environments/connectivity/runtime-environment-manual-disconnect'
import { isWslMoveHostReady, prepareWslMoveOrchestratorHost } from './wsl-move-orchestrator-host'

const environmentId = defaultWslOrcadEnvironmentId('Ubuntu')
const store = vi.hoisted(() => ({
  reads: 0,
  onRead: (_read: number): void => {},
  save: async (): Promise<void> => {}
}))
vi.mock('../../wsl/host-lifecycle/wsl-host-connection-record', async (importOriginal) => ({
  ...(await importOriginal<typeof ConnectionRecord>()),
  saveWslHostConnection: () => store.save(),
  readWslHostRecordsQuietly: async () => {
    store.onRead(++store.reads)
    return [
      { kind: 'wsl', distro: 'Ubuntu', localPort: 1, remotePort: 2, environmentId, createdAt: 1 }
    ]
  }
}))
vi.mock('../runtime-environments/status/runtime-environment-contact-loss', () => ({
  clearRuntimeEnvironmentContactLoss: () => {}
}))
vi.mock('./wsl-move-host-connect', () => ({ wslHostRemovalPending: async () => false }))
vi.mock('../../wsl/discovery/wsl-background-distro-gate', () => ({
  readSettledConfirmedRunningWslDistros: async () => ({ status: 'confirmed', distros: ['Ubuntu'] })
}))

const MINUTE = 60_000
let service: WslHostService
const connect = vi.fn(async () => {
  // As the connection manager does: reported, not awaited.
  void service.handleConnectionChange('Ubuntu', null, { state: 'ready', census: null })
})

beforeEach(() => {
  store.reads = 0
  store.onRead = () => {}
  store.save = async () => {}
  connect.mockClear()
  service = new WslHostService({
    userDataPath: () => '/profile',
    isEnabled: () => true,
    hasServerFiles: () => true,
    publish: () => {},
    pairingChanged: () => {},
    ready: () => {},
    removed: () => {},
    deferUntilRunning: () => {},
    readDistroId: async () => 'guid',
    recheckStoppedDistros: async () => false
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a connect reads only this member.
  service.attach({ connect } as unknown as WslHostConnector)
  setWslHostService(service)
})
afterEach(() => {
  setWslHostService(null)
  clearRuntimeEnvironmentManualDisconnect(environmentId)
})

// Read 1 is the check's own look at the choice; the user can disconnect during the two after it.
it.each([2, 3])('connects nothing once the user disconnects during read %i', async (at) => {
  store.onRead = (read) => {
    if (read === at) {
      markRuntimeEnvironmentManuallyDisconnected(environmentId)
    }
  }
  await expect(
    prepareWslMoveOrchestratorHost('/profile', 'Ubuntu', () => true, true)
  ).resolves.toBe('failed')
  expect(store.reads).toBeGreaterThanOrEqual(at)
  expect(connect).not.toHaveBeenCalled()
})

it('checks once when its own connect shows ready only after the pairing is saved', async () => {
  let finishSave = (): void => {}
  store.save = () => new Promise((resolve) => (finishSave = resolve))
  const ports = fakePorts({
    isHostReady: isWslMoveHostReady,
    prepareHost: (distro, stillWanted, onTimer) =>
      prepareWslMoveOrchestratorHost('/profile', distro, stillWanted, onTimer),
    preview: vi.fn(async () => ready('Ubuntu', [blocker])),
    load: () => ({
      kind: 'readable',
      unknownKeys: new Set(),
      records: new Map([
        [
          wslMoveJournalKey('Ubuntu'),
          {
            distro: 'Ubuntu',
            state: { kind: 'deferred', blockers: [blocker], rechecks: 1 },
            attempts: 0,
            appVersion: '1.0.0',
            updatedAt: 0,
            answer: null
          }
        ]
      ])
    })
  })
  const orchestrator = new WslMoveOrchestrator(ports)
  let wasReady = false
  service.onStatusesChanged(() => {
    const now = isWslMoveHostReady('Ubuntu')
    if (now && !wasReady) {
      void orchestrator.trigger('Ubuntu', 'connect')
    }
    wasReady = now
  })
  await ports.advance(5 * MINUTE)
  expect(connect).toHaveBeenCalledTimes(1)
  finishSave()
  await ports.advance(0)
  await orchestrator.whenIdle()
  expect(ports.preview).toHaveBeenCalledTimes(1)
  await ports.advance(29 * MINUTE)
  expect(ports.preview).toHaveBeenCalledTimes(1)
  orchestrator.dispose()
})
