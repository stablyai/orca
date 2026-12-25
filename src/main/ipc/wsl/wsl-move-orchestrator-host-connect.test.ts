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
import {
  noteWslHostIdleStop,
  withWslHostIdleStop
} from '../../wsl/host-lifecycle/wsl-host-idle-stop'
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
  added: true,
  connectOnLaunch: true,
  onRunningRead: (): void => {},
  save: async (): Promise<void> => {}
}))
vi.mock('../../wsl/host-lifecycle/wsl-host-connection-record', async (importOriginal) => ({
  ...(await importOriginal<typeof ConnectionRecord>()),
  saveWslHostConnection: () => store.save(),
  readWslHostRecordsQuietly: async () => {
    store.onRead(++store.reads)
    return store.added
      ? [
          {
            kind: 'wsl',
            distro: 'Ubuntu',
            localPort: 1,
            remotePort: 2,
            environmentId,
            createdAt: 1,
            connectOnLaunch: store.connectOnLaunch
          }
        ]
      : []
  }
}))
vi.mock('../runtime-environments/status/runtime-environment-contact-loss', () => ({
  clearRuntimeEnvironmentContactLoss: () => {}
}))
vi.mock('./wsl-move-host-connect', () => ({ wslHostRemovalPending: async () => false }))
vi.mock('../../wsl/discovery/wsl-background-distro-gate', () => ({
  readSettledConfirmedRunningWslDistros: async () => {
    store.onRunningRead()
    return { status: 'confirmed', distros: ['Ubuntu'] }
  }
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
  store.added = true
  store.connectOnLaunch = true
  store.onRunningRead = () => {}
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
  withWslHostIdleStop('Ubuntu', null, { state: 'ready', census: null })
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
    prepareHost: (distro, stillWanted, nobodyActed) =>
      prepareWslMoveOrchestratorHost('/profile', distro, stillWanted, nobodyActed),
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

it('never adds back a host the user removes while an earlier move settles', async () => {
  const add = vi.spyOn(service, 'add').mockResolvedValue({ ok: true, environmentId })
  const ports = fakePorts({
    isHostReady: isWslMoveHostReady,
    hasHost: async () => (await service.recordForEnvironment(environmentId)) !== null,
    prepareHost: (...request) => prepareWslMoveOrchestratorHost('/profile', ...request),
    unsettledMove: () => 'in-doubt',
    load: () => ({
      kind: 'readable',
      unknownKeys: new Set(),
      records: new Map([
        [
          wslMoveJournalKey('Ubuntu'),
          {
            distro: 'Ubuntu',
            state: { kind: 'parked', reason: 'declined', cause: 'not-asked' },
            attempts: 0,
            appVersion: '1.0.0',
            updatedAt: 0,
            answer: { choice: 'not-asked' }
          }
        ]
      ])
    })
  })
  const orchestrator = new WslMoveOrchestrator(ports)
  const removed = vi.fn(() => {
    store.added = false
    orchestrator.releasedByUser('Ubuntu', 'removed')
  })
  store.onRunningRead = removed
  await orchestrator.trigger('Ubuntu', 'project-opened')
  expect(removed).toHaveBeenCalledOnce()
  expect(add).not.toHaveBeenCalled()
  orchestrator.dispose()
})

function settling(settleMove: () => Promise<null>): WslMoveOrchestrator {
  return new WslMoveOrchestrator(
    fakePorts({
      isHostReady: isWslMoveHostReady,
      hasHost: async () => (await service.recordForEnvironment(environmentId)) !== null,
      prepareHost: (...request) => prepareWslMoveOrchestratorHost('/profile', ...request),
      unsettledMove: () => 'in-doubt',
      settleMove,
      load: () => ({
        kind: 'readable',
        unknownKeys: new Set(),
        records: new Map([
          [
            wslMoveJournalKey('Ubuntu'),
            {
              distro: 'Ubuntu',
              state: { kind: 'backoff', nextAttemptAt: 0, reason: 'x' },
              attempts: 0,
              appVersion: '1.0.0',
              updatedAt: 0,
              answer: null
            }
          ]
        ])
      })
    })
  )
}

it.each([
  [
    'set not to connect at launch',
    () => {
      store.connectOnLaunch = false
    }
  ],
  ['Orca stopped idle', () => noteWslHostIdleStop(environmentId)],
  [
    'waiting for an update',
    () =>
      service.handleConnectionChange('Ubuntu', null, {
        state: 'failed',
        reason: 'x',
        terminals: 'unverifiable',
        deferredUpdate: {
          candidateVersion: '2.0.0',
          code: 'live_terminals',
          reason: 'x',
          forceable: true
        }
      })
  ]
])('settles through a host %s only when the user opens a project', async (_label, leaveOff) => {
  await leaveOff()
  const settleMove = vi.fn(async () => null)
  const orchestrator = settling(settleMove)
  for (const wake of ['timer', 'startup', 'connect', 'project-restored'] as const) {
    await orchestrator.trigger('Ubuntu', wake)
  }
  expect(connect).not.toHaveBeenCalled()
  expect(settleMove).not.toHaveBeenCalled()
  // Right after: the restore never uses up the user's own open.
  await orchestrator.trigger('Ubuntu', 'project-opened')
  expect(connect).toHaveBeenCalledOnce()
  expect(settleMove).toHaveBeenCalledOnce()
  orchestrator.dispose()
})

it('settles for a restored project when its host is connected, or connects at launch', async () => {
  const settleMove = vi.fn(async () => null)
  const restore = async (): Promise<void> => {
    const orchestrator = settling(settleMove)
    await orchestrator.trigger('Ubuntu', 'project-restored')
    orchestrator.dispose()
  }
  await restore()
  expect(connect).toHaveBeenCalledOnce()
  expect(settleMove).toHaveBeenCalledOnce()
  store.connectOnLaunch = false
  await restore()
  expect(connect).toHaveBeenCalledOnce()
  expect(settleMove).toHaveBeenCalledTimes(2)
})

it("starts Orca's own move through no host set not to connect at launch, only the user's", async () => {
  store.connectOnLaunch = false
  const ports = fakePorts({
    isHostReady: isWslMoveHostReady,
    prepareHost: (...request) => prepareWslMoveOrchestratorHost('/profile', ...request)
  })
  const orchestrator = new WslMoveOrchestrator(ports)
  for (const wake of ['project-restored', 'project-opened'] as const) {
    await orchestrator.trigger('Ubuntu', wake)
  }
  expect(connect).not.toHaveBeenCalled()
  expect(ports.start).not.toHaveBeenCalled()
  await orchestrator.trigger('Ubuntu', 'user')
  expect(ports.start).toHaveBeenCalledOnce()
  orchestrator.dispose()
})

it("connects a host set not to connect at launch for the user's waiting move only once they open a project", async () => {
  store.connectOnLaunch = false
  const ports = fakePorts({
    isHostReady: isWslMoveHostReady,
    prepareHost: (...request) => prepareWslMoveOrchestratorHost('/profile', ...request),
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
            answer: null,
            userAsked: true,
            userAskedAt: 0
          }
        ]
      ])
    })
  })
  const orchestrator = new WslMoveOrchestrator(ports)
  for (const wake of ['timer', 'startup', 'connect', 'project-restored'] as const) {
    await orchestrator.trigger('Ubuntu', wake)
    expect(connect, wake).not.toHaveBeenCalled()
  }
  expect(ports.start).not.toHaveBeenCalled()
  await orchestrator.trigger('Ubuntu', 'project-opened')
  expect(connect).toHaveBeenCalledOnce()
  expect(ports.start).toHaveBeenCalledOnce()
  orchestrator.dispose()
})
