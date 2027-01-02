import { ipcMain } from 'electron'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, type Mock, vi } from 'vitest'
import type { WslMovePreview } from '#shared/wsl-move/wsl-move-driver-types'
import type * as PreviewDriver from '../../persistence/moving-wsl-projects/execution/wsl-move-driver-preview'
import type { WslMoveDriverDeps } from '../../persistence/moving-wsl-projects/execution/wsl-move-driver-ports'
import type * as Driver from '../../persistence/moving-wsl-projects/wsl-move-driver'
import type { WslMoveOrchestratorRecord } from '#shared/wsl-move/wsl-move-orchestrator-types'
import type * as RegistryId from '../../wsl/discovery/wsl-distro-registry-id'
import type * as OrchestratorStart from './wsl-move-orchestrator-start'

type State = {
  handlers: Map<string, (...args: unknown[]) => unknown>
  track: Mock
  preview: WslMovePreview | null
  orchestrator: WslMoveOrchestrator | null
}
const state = vi.hoisted((): State => ({
  handlers: new Map(),
  track: vi.fn(),
  preview: null,
  orchestrator: null
}))

vi.mock('electron', () => ({
  app: { getPath: () => '/nowhere', getVersion: () => '0.0.0' },
  ipcMain: {
    handle: (channel: string, listener: (...args: unknown[]) => unknown) =>
      state.handlers.set(channel, listener),
    removeHandler: () => {}
  }
}))
vi.mock('../../wsl/host-lifecycle/wsl-host-gate', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  wslHostsAcceptNewWork: () => true,
  wslHostsOptedIn: () => true
}))
vi.mock(
  '../../persistence/moving-wsl-projects/execution/wsl-move-driver-preview',
  async (importOriginal) => {
    const driver = await importOriginal<typeof PreviewDriver>()
    return {
      ...driver,
      previewWslMove: async (...args: Parameters<typeof driver.previewWslMove>) =>
        state.preview ?? (await driver.previewWslMove(...args))
    }
  }
)
vi.mock('../../persistence/moving-wsl-projects/wsl-move-driver', async (importOriginal) => ({
  ...(await importOriginal<typeof Driver>()),
  moveProjectsToWslHost: async () => finished
}))
vi.mock('./wsl-move-orchestrator-start', async (importOriginal) => ({
  ...(await importOriginal<typeof OrchestratorStart>()),
  currentWslMoveOrchestrator: () => state.orchestrator
}))
vi.mock('../../wsl/discovery/wsl-distro-registry-id', async (importOriginal) => ({
  ...(await importOriginal<typeof RegistryId>()),
  readWslDistroRegistrations: async () => null
}))
vi.mock('../../telemetry/client', () => ({ track: state.track }))

import { registerWslMoveHandlers } from './wsl-move-handlers'
import { WslMoveOrchestrator } from '../../persistence/moving-wsl-projects/wsl-move-orchestrator'
import { wslMoveCutoverFixture } from '../../persistence/__fixtures__/wsl-mover/wsl-move-cutover-fixture'
import { seedWslMoveCutover } from '../../persistence/__fixtures__/wsl-mover/wsl-move-journal-seeding'
import { createWslMoveOrchestratorStore } from '../../persistence/moving-wsl-projects/orchestration/wsl-move-orchestrator-store'
import {
  loadWslHostSetupFailures,
  wslBridgeHoldReasons
} from '../../wsl/host-lifecycle/setup-failures/wsl-host-setup-failures'
import { holdOnlineForStoppedMoves, noteSavedStoppedMoves } from './wsl-move-stopped-hold-online'
import { loadWslMoveFence } from '../../persistence/moving-wsl-projects/quiescence/wsl-move-scope-guard'
import { rootsOf } from '../../wsl/host-lifecycle/wsl-bridge-offline.test-support'
import { lastKnownWslMappedDrives } from '../../wsl/filesystem/wsl-mapped-drive-last-known-read'
import { rememberWslMappedDriveRead } from '../../wsl/filesystem/wsl-mapped-drive-last-known'
import {
  fakePorts,
  moved as finished,
  ready
} from '../../persistence/moving-wsl-projects/orchestration/wsl-move-orchestrator.test-support'

const repo = (id: string) => ({
  id,
  path: `\\\\wsl.localhost\\Ubuntu\\home\\dev\\${id}`,
  displayName: id,
  badgeColor: '#000',
  addedAt: 0
})
let isOnDrive = false
let added: ReturnType<typeof repo>[] = []
const readCatalog = () => ({
  repos: [
    repo('r1'),
    { ...repo('r2'), ...(isOnDrive ? { path: 'Z:\\home\\dev\\r2' } : {}) },
    ...added
  ],
  folderWorkspaces: [],
  projectGroups: []
})

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the driver is replaced, so only these are used.
const catalogOnly = () => ({ readCatalog, now: () => new Date(0) }) as unknown as WslMoveDriverDeps

const roots = rootsOf(() => readCatalog().repos)
const platform = Object.getOwnPropertyDescriptor(process, 'platform')!
let userData: string
beforeEach(() => {
  userData = mkdtempSync(join(tmpdir(), 'orca-move-handlers-'))
  // A drive letter can be mapped into a distro only there.
  Object.defineProperty(process, 'platform', { value: 'win32' })
  loadWslMoveFence(userData)
  loadWslHostSetupFailures(userData, roots)
})
afterEach(() => {
  isOnDrive = false
  added = []
  lastKnownWslMappedDrives.clear()
  Object.defineProperty(process, 'platform', platform)
  rmSync(userData, { recursive: true, force: true })
})

it("reports a failed preview in the dialog as the user's", async () => {
  const driverDeps = (): never => {
    throw new Error('wsl_move_already_in_flight')
  }
  registerWslMoveHandlers(ipcMain, '/nowhere', () => true, driverDeps)
  const preview = state.handlers.get('wslMove:preview')
  await expect(preview?.({ sender: { id: 1 } }, { distro: 'Ubuntu' })).rejects.toThrow(
    'wsl_move_already_in_flight'
  )
  expect(state.track).toHaveBeenCalledWith(
    'wsl_move',
    expect.objectContaining({
      outcome: 'preview_failed',
      reset_reason: 'move_in_flight',
      initiator: 'user'
    })
  )
})

// A count that starts again ends the hold that keeps every project of the distro usable.
it('counts failed tries from zero only after a check of everything left', async () => {
  const ports = fakePorts()
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  vi.mocked(ports.preview).mockRejectedValue(new Error('broken'))
  const orchestrator = new WslMoveOrchestrator(ports)
  state.orchestrator = orchestrator
  await orchestrator.trigger('Ubuntu', 'connect')
  registerWslMoveHandlers(ipcMain, '/nowhere', () => true, catalogOnly)
  const triesAfter = async (repoIds: string[], more: object = {}) => {
    state.preview = Object.assign(ready('Ubuntu'), { repoIds, ...more })
    const request = { distro: 'Ubuntu', repoIds, folderWorkspaceIds: [] }
    await state.handlers.get('wslMove:preview')?.({ sender: { id: 1 } }, request)
    return orchestrator.list()[0]?.failing?.tries
  }
  expect(await triesAfter(['r1'])).toBe(1)
  expect(await triesAfter(['r1'], { later: [{ kind: 'repo', id: 'r2' }] })).toBe(1)
  isOnDrive = true
  // Windows didn't answer for the drive yet.
  expect(await triesAfter(['r1'])).toBe(1)
  rememberWslMappedDriveRead('Z', '\\\\wsl.localhost\\Ubuntu', 0)
  expect(await triesAfter(['r1'])).toBe(1)
  // Only a project the check itself says can't move doesn't count, as it gets its own hold.
  added = [repo('r3')]
  const refused = [{ kind: 'repo', id: 'r2', reason: 'mixed-locations' }]
  expect(await triesAfter(['r1'], { refused })).toBe(1)
  expect(await triesAfter(['r1'], { heldByHost: [{ kind: 'repo', id: 'r2' }] })).toBe(1)
  expect(await triesAfter(['r1'], { refused, heldByHost: [{ kind: 'repo', id: 'r3' }] })).toBe(0)
  orchestrator.dispose()
})

const DAY = 24 * 60 * 60_000

// Kept, the next launch would bring the bridge back for projects a move now takes.
it.each<[string, string[], Partial<WslMoveOrchestratorRecord>, string[]]>([
  ['all projects, after failed starts', ['r1', 'r2'], {}, []],
  [
    'all projects, after Orca gave up',
    ['r1', 'r2'],
    { state: { kind: 'parked', reason: 'attempts-exhausted' }, failing: undefined },
    []
  ],
  [
    'all projects, after a cancelled last try',
    ['r1', 'r2'],
    { state: { kind: 'parked', reason: 'not-now', until: DAY * 9 }, attempts: 4 },
    []
  ],
  ['one of two projects', ['r1'], {}, ['keeps_failing']],
  ['one, with the other on a mapped drive', ['r1'], {}, ['keeps_failing']]
])('a finished move of %s, then a new launch', async (name, repoIds, saved, reasons) => {
  isOnDrive = name.includes('drive')
  rememberWslMappedDriveRead('Z', '\\\\wsl.localhost\\Ubuntu', 0)
  const store = createWslMoveOrchestratorStore(userData)
  const record: WslMoveOrchestratorRecord = {
    distro: 'Ubuntu',
    state: { kind: 'backoff', nextAttemptAt: DAY * 9, reason: 'x', retries: 4 },
    attempts: 0,
    appVersion: '1.0.0',
    updatedAt: 0,
    failing: { tries: 4, since: 0, last: DAY },
    ...saved
  }
  store.save(new Map([['local-wsl:ubuntu', record]]))
  const launch = async () => {
    loadWslHostSetupFailures(userData, roots)
    await noteSavedStoppedMoves(userData)
    return await wslBridgeHoldReasons()
  }
  expect(await launch()).toHaveLength(saved.attempts ? 0 : 1)
  const held = holdOnlineForStoppedMoves(createWslMoveOrchestratorStore(userData))
  const orchestrator = new WslMoveOrchestrator(fakePorts({ ...held, now: () => DAY * 2 }))
  state.orchestrator = orchestrator
  registerWslMoveHandlers(ipcMain, userData, () => true, catalogOnly)
  const moves = async (id: string, ids: string[], extra = {}) => {
    seedWslMoveCutover(userData, wslMoveCutoverFixture(id, 'retained', extra, { repoIds: ids }))
    const request = { distro: 'Ubuntu', repoIds: ids, folderWorkspaceIds: [] }
    await state.handlers.get('wslMove:start')?.({ sender: { id: 1 } }, request)
  }
  const heldAfterLaunch = async (expected: string[]) => {
    await vi.waitFor(async () => expect(await wslBridgeHoldReasons()).toEqual(expected))
    added = [repo('new')]
    await vi.waitFor(async () => expect(await launch()).toEqual(expected))
    added = []
  }
  await moves('m1', repoIds)
  await heldAfterLaunch(reasons)
  if (reasons.length > 0) {
    await moves('m2', ['r2'], { supersedesMigrationId: 'm1' })
    await heldAfterLaunch([])
  }
  orchestrator.dispose()
})
