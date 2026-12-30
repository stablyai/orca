import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, type Mock, vi } from 'vitest'
import type { WslMovePreview } from '#shared/wsl-move/wsl-move-driver-types'
import type * as PreviewDriver from '../../persistence/moving-wsl-projects/execution/wsl-move-driver-preview'
import type { WslMoveDriverDeps } from '../../persistence/moving-wsl-projects/execution/wsl-move-driver-ports'
import type * as Driver from '../../persistence/moving-wsl-projects/wsl-move-driver'
import type { WslMoveOrchestratorRecord } from '#shared/wsl-move/wsl-move-orchestrator-types'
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
vi.mock('../../telemetry/client', () => ({ track: state.track }))

import { registerWslMoveHandlers } from './wsl-move-handlers'
import { WslMoveOrchestrator } from '../../persistence/moving-wsl-projects/wsl-move-orchestrator'
import { wslMoveCutoverFixture } from '../../persistence/__fixtures__/wsl-mover/wsl-move-cutover-fixture'
import { seedWslMoveCutover } from '../../persistence/__fixtures__/wsl-mover/wsl-move-journal-seeding'
import { createWslMoveOrchestratorStore } from '../../persistence/moving-wsl-projects/orchestration/wsl-move-orchestrator-store'
import {
  loadWslHostSetupFailures,
  wslBridgeHoldReasons
} from '../../wsl/host-lifecycle/wsl-host-setup-failures'
import { holdOnlineForStoppedMoves, noteSavedStoppedMoves } from './wsl-move-stopped-hold-online'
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
const readCatalog = () => ({
  repos: [repo('r1'), { ...repo('r2'), ...(isOnDrive ? { path: 'Z:\\home\\dev\\r2' } : {}) }],
  folderWorkspaces: [],
  projectGroups: []
})

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the driver is replaced, so only these are used.
const catalogOnly = () => ({ readCatalog, now: () => new Date(0) }) as unknown as WslMoveDriverDeps

let userData: string
beforeEach(() => {
  userData = mkdtempSync(join(tmpdir(), 'orca-move-handlers-'))
})
afterEach(() => {
  isOnDrive = false
  rmSync(userData, { recursive: true, force: true })
})

/** Runs a handler as on Windows, where a drive letter can be mapped into the distro. */
async function onWindows(channel: string, request: object): Promise<void> {
  const platform = Object.getOwnPropertyDescriptor(process, 'platform')!
  Object.defineProperty(process, 'platform', { value: 'win32' })
  try {
    await state.handlers.get(channel)?.({ sender: { id: 1 } }, request)
  } finally {
    Object.defineProperty(process, 'platform', platform)
  }
}

it("reports a failed preview in the dialog as the user's", async () => {
  const driverDeps = (): never => {
    throw new Error('wsl_move_already_in_flight')
  }
  registerWslMoveHandlers(
    () => '/nowhere',
    () => true,
    driverDeps
  )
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
  registerWslMoveHandlers(
    () => '/nowhere',
    () => true,
    catalogOnly
  )
  const triesAfter = async (preview: WslMovePreview, repoIds?: string[]) => {
    state.preview = preview
    const request = { distro: 'Ubuntu', ...(repoIds ? { repoIds, folderWorkspaceIds: [] } : {}) }
    await onWindows('wslMove:preview', request)
    return orchestrator.list()[0]?.failing?.tries
  }
  expect(await triesAfter(ready('Ubuntu'), ['r1'])).toBe(1)
  expect(
    await triesAfter(Object.assign(ready('Ubuntu'), { later: [{ kind: 'repo', id: 'r2' }] }))
  ).toBe(1)
  // The check of one project names no drive of the other; at first Windows didn't answer for it.
  isOnDrive = true
  expect(await triesAfter(ready('Ubuntu'), ['r1', 'r2'])).toBe(1)
  rememberWslMappedDriveRead('Z', '\\\\wsl.localhost\\Ubuntu', 0)
  expect(await triesAfter(ready('Ubuntu'), ['r1'])).toBe(1)
  expect(await triesAfter(ready('Ubuntu'), ['r1', 'r2'])).toBe(0)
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
  let here = ['r1', 'r2']
  const launch = async () => {
    loadWslHostSetupFailures(userData, () => here.map((id) => repo(id).path))
    await noteSavedStoppedMoves(userData)
    return await wslBridgeHoldReasons()
  }
  expect(await launch()).toHaveLength(saved.attempts ? 0 : 1)
  const held = holdOnlineForStoppedMoves(createWslMoveOrchestratorStore(userData))
  const orchestrator = new WslMoveOrchestrator(fakePorts({ ...held, now: () => DAY * 2 }))
  state.orchestrator = orchestrator
  registerWslMoveHandlers(
    () => userData,
    () => true,
    catalogOnly
  )
  seedWslMoveCutover(userData, wslMoveCutoverFixture('m1', 'retained', {}, { repoIds }))
  here = here.filter((id) => !repoIds.includes(id))
  const request = { distro: 'Ubuntu', repoIds, folderWorkspaceIds: [] }
  await onWindows('wslMove:start', request)
  orchestrator.dispose()
  await vi.waitFor(async () => expect(await wslBridgeHoldReasons()).toEqual(reasons))
  here.push('new')
  await vi.waitFor(async () => expect(await launch()).toEqual(reasons))
})
