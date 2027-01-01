// @orca-isolated-worker -- vi.mock replaces the running-distro read.
// The real service and connection manager over a fake WSL side.
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { WslMoveResult } from '#shared/wsl-move/wsl-move-driver-types'
import type { WslHostDeploymentRecord } from '#shared/remote-runtime/host-store/wsl-host-deployment-store'
import type * as DistroGate from '../../discovery/wsl-background-distro-gate'
import { execTimeout } from '../../../ssh/remote-exec/exec-timeout.test-support'
import { WslOrcadConnectionManager } from '../../orcad/connection/wsl-orcad-connection'
import type { WslOrcadConnection } from '../../orcad/connection/wsl-orcad-connection-types'
import { WslHostAccountChangedError } from '../../orcad/wsl-orcad-account-facts'
import type * as AccountMigration from '../connecting/wsl-host-account-migration'
import type * as EnvironmentStore from '#shared/remote-runtime/host-store/runtime-environment-store'
import type * as ConnectionRecord from '../connecting/wsl-host-connection-record'
import type { WslHostConnector } from '../connecting/wsl-host-connector-contract'
import { WslHostService } from '../wsl-host-service'
import { notingLeftBehind } from '../../../ipc/wsl/wsl-move-left-behind-hold'
import { holdOnlineForStoppedMoves } from '../../../ipc/wsl/wsl-move-stopped-hold-online'
import { createWslMoveOrchestratorStore } from '../../../persistence/moving-wsl-projects/orchestration/wsl-move-orchestrator-store'
import {
  fakePorts,
  moved,
  ready
} from '../../../persistence/moving-wsl-projects/orchestration/wsl-move-orchestrator.test-support'
import { WslMoveOrchestrator } from '../../../persistence/moving-wsl-projects/wsl-move-orchestrator'
import {
  loadWslHostSetupFailures,
  noteWslHostAddResult,
  noteWslHostSetUp,
  noteWslHostSetupError
} from './wsl-host-setup-failures'

const readRunning = vi.hoisted(() =>
  vi.fn(async () => ({ status: 'confirmed', distros: ['Ubuntu'] }))
)
vi.mock('../../discovery/wsl-background-distro-gate', async (importOriginal) => ({
  ...(await importOriginal<typeof DistroGate>()),
  readSettledConfirmedRunningWslDistros: readRunning
}))

vi.mock('../connecting/wsl-host-connection-record', async (importOriginal) => ({
  ...(await importOriginal<typeof ConnectionRecord>()),
  readWslHostRecordsQuietly: async () => records
}))

vi.mock('#shared/remote-runtime/host-store/runtime-environment-store', async (importOriginal) => ({
  ...(await importOriginal<typeof EnvironmentStore>()),
  resolveEnvironment: async () => ({ orcadDeployment: records[0] })
}))

vi.mock('../connecting/wsl-host-account-migration', async (importOriginal) => ({
  ...(await importOriginal<typeof AccountMigration>()),
  findPairedWslAccount: async () => ({ linuxUser: 'other' }),
  connectAsPairedWslAccount: async (
    _userDataPath: string,
    _record: unknown,
    _found: unknown,
    connect: () => Promise<unknown>
  ) => void (await connect())
}))

let userData: string
let records: WslHostDeploymentRecord[] = []
let enabled = true
let holdsUbuntu: () => Promise<boolean>
const saved = () => existsSync(join(userData, 'wsl-host-setup-failures.json'))

beforeEach(() => {
  enabled = true
  records = []
  userData = mkdtempSync(join(tmpdir(), 'orca-setup-failures-'))
  holdsUbuntu = loadWslHostSetupFailures(userData, () => ['\\\\wsl$\\Ubuntu\\home\\u\\repo'])
})
afterEach(() => rmSync(userData, { recursive: true, force: true }))

function hostService(
  deploy: (manager: WslOrcadConnectionManager) => Promise<never>,
  distro: Partial<WslHostConnector> & { state?: 'stopped' } = {}
) {
  const { state = 'running', ...more } = distro
  const service = new WslHostService({
    userDataPath: () => userData,
    isEnabled: () => enabled,
    hasServerFiles: () => true,
    publish: () => {},
    pairingChanged: () => {},
    ready: () => {},
    removed: () => {},
    readRunningDistros: async () => ({ status: 'confirmed', distros: ['Ubuntu'] })
  })
  const manager: WslOrcadConnectionManager = new WslOrcadConnectionManager({
    onChange: (distro, connection, status) =>
      void service.handleConnectionChange(distro, connection, status),
    deployAndLaunch: () => deploy(manager)
  })
  const connect = vi.fn<WslHostConnector['connect']>((distro, options) =>
    // As the connector does: a no-boot connect publishes no Connecting of its own.
    manager.ensure(distro, options?.noBoot ? { requireRunning: async () => true } : {})
  )
  const readOrcadPublicKey = vi.fn<WslHostConnector['readOrcadPublicKey']>(async () => null)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only what an Add uses
  service.attach({
    listDistros: async () => [{ name: 'Ubuntu', id: 'guid', version: 2, state }],
    readOrcadPublicKey,
    connect,
    get: (distro) => manager.get(distro),
    disconnect: (distro) => manager.close(distro),
    releaseHolder: async () => {},
    isSettling: () => false,
    ...more
  } as Partial<WslHostConnector> as WslHostConnector)
  return { service, connect, readOrcadPublicKey }
}

const RECORD: WslHostDeploymentRecord = {
  kind: 'wsl',
  distro: 'Ubuntu',
  environmentId: 'wsl:ubuntu',
  localPort: 1,
  remotePort: 2,
  createdAt: 1
}

const failed = async (): Promise<never> => {
  throw new Error('could not download Node')
}

it('saves a failed Add, but not one the user or a quit closed', async () => {
  const closed = hostService(async (manager) => {
    await manager.close('Ubuntu')
    return failed()
  })
  expect(await closed.service.add({ distro: 'Ubuntu' })).toMatchObject({
    ok: false,
    failureReason: 'interrupted'
  })
  expect(saved()).toBe(false)

  await hostService(failed).service.add({ distro: 'Ubuntu' })
  await vi.waitFor(() => expect(saved()).toBe(true))
})

it('saves an Add whose distro runs although starting it failed', async () => {
  await hostService(failed, { state: 'stopped', startForAdd: failed }).service.add({
    distro: 'Ubuntu',
    startIfStopped: true
  })
  await vi.waitFor(async () => expect(await holdsUbuntu()).toBe(true))
})

it('saves no failed start once the user turned WSL hosts off', async () => {
  const { service } = hostService(failed, {
    state: 'stopped',
    startForAdd: async () => {
      enabled = false
      return failed()
    }
  })
  await service.add({ distro: 'Ubuntu', startIfStopped: true })
  // Another distro's save comes after anything that start could have noted.
  noteWslHostAddResult('Debian', { ok: false, kind: 'ssh-managed', message: '' })
  await vi.waitFor(() => expect(saved()).toBe(true))
  expect(await holdsUbuntu()).toBe(false)
})

// Only the move's own connect looks for the paired account.
it('leaves a changed default user at app start to the paired-account try', async () => {
  records = [RECORD]
  const { service, connect } = hostService(async () => {
    throw new WslHostAccountChangedError('Ubuntu', { uid: '1000', name: 'v' })
  })
  readRunning.mockClear()
  await service.connectRunningHostsAtLaunch()
  expect(connect).toHaveBeenCalledTimes(1)
  // A counted failure first asks whether the distro still runs.
  expect(readRunning).not.toHaveBeenCalled()

  await expect(service.connect('wsl:ubuntu', { noBoot: true, background: true })).rejects.toThrow()
  await vi.waitFor(async () => expect(await holdsUbuntu()).toBe(true))
})

it("never lets Orca's own Add start a distro that stopped after the list was read", async () => {
  const { service, connect, readOrcadPublicKey } = hostService(failed)
  await service.add({ distro: 'Ubuntu', startIfStopped: false, noBoot: true })
  expect(readOrcadPublicKey).toHaveBeenCalledWith('Ubuntu', true)
  expect(connect).toHaveBeenCalledWith('Ubuntu', expect.objectContaining({ noBoot: true }))
})

it("saves an automatic connect's failure only once the host fails again, and never after it was up", async () => {
  records = [RECORD]
  const { service } = hostService(failed)
  const connect = () =>
    expect(service.connect('wsl:ubuntu', { noBoot: true, background: true })).rejects.toThrow()
  await connect()
  await vi.waitFor(() => expect(service.getStatuses()[0]?.state).toBe('failed'))
  // Another distro's save comes after anything the first failure could have noted.
  noteWslHostAddResult('Debian', { ok: false, kind: 'ssh-managed', message: '' })
  await vi.waitFor(() => expect(saved()).toBe(true))
  expect(await holdsUbuntu()).toBe(false)

  await connect()
  await vi.waitFor(async () => expect(await holdsUbuntu()).toBe(true))

  await noteWslHostSetUp('Ubuntu')
  await expect(service.connect('wsl:ubuntu')).rejects.toThrow()
  await vi.waitFor(() => expect(service.getStatuses()[0]?.state).toBe('failed'))
  await noteWslHostSetupError('Ubuntu', new Error('could not download Node'), {})
  expect(await holdsUbuntu()).toBe(false)
})

it('waits for the second try with the paired account before it saves a failed connect', async () => {
  const { service, connect } = hostService(async () => {
    throw new WslHostAccountChangedError('Ubuntu', { uid: '1000', name: 'u' })
  })
  records = [RECORD]
  connect.mockImplementationOnce(connect.getMockImplementation()!)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the service never reads it here
  connect.mockResolvedValue({} as WslOrcadConnection)
  await service.connect('wsl:ubuntu')
  expect(connect).toHaveBeenCalledTimes(2)
  // Another distro's save comes after anything the first try could have noted.
  noteWslHostAddResult('Debian', { ok: false, kind: 'ssh-managed', message: '' })
  await vi.waitFor(() => expect(saved()).toBe(true))
  expect(await holdsUbuntu()).toBe(false)
})

it('holds after a set-up command that got no answer while the computer was awake', async () => {
  await noteWslHostSetupError('Ubuntu', await execTimeout(0), { adding: true })
  expect(await holdsUbuntu()).toBe(true)
})

// A check proves nothing about a start that fails each time, after checks that pass.
it.each<[string, () => Promise<WslMoveResult>]>([
  ['throws', () => Promise.reject(new Error('connection lost'))],
  [
    'is refused',
    async () => ({ outcome: 'refused', code: 'wsl_move_pause_failed', detail: 'terminals-changed' })
  ]
])('holds for a move whose start %s until one finishes', async (_name, start) => {
  const store = holdOnlineForStoppedMoves(createWslMoveOrchestratorStore(userData))
  const ports = fakePorts({ ...store, start: vi.fn(start) })
  const orchestrator = new WslMoveOrchestrator(ports)
  await orchestrator.trigger('Ubuntu', 'connect')
  for (let step = 0; step < 60; step++) {
    await ports.advance(5 * 60_000)
  }
  expect(vi.mocked(ports.start).mock.calls.length).toBeGreaterThanOrEqual(4)
  await vi.waitFor(async () => expect(await holdsUbuntu()).toBe(true))
  orchestrator.userPreviewed('Ubuntu', ready('Ubuntu'))
  expect(orchestrator.list()[0]?.failing?.tries).toBeGreaterThanOrEqual(4)
  notingLeftBehind('Ubuntu', ready('Ubuntu'))
  await noteWslHostSetUp('Ubuntu')
  expect(await holdsUbuntu()).toBe(true)

  vi.mocked(ports.start).mockResolvedValue(moved)
  await orchestrator.userAction('Ubuntu', 'retry')
  await orchestrator.whenIdle()
  await vi.waitFor(async () => expect(await holdsUbuntu()).toBe(false))
  orchestrator.dispose()
})
