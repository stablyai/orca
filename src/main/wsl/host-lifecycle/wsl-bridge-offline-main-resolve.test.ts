// @orca-isolated-worker -- vi.mock replaces the running-distro read.
import { existsSync, readFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { installFakeAppEnvironment } from '../../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
import { phoneHoldsWslMoves } from '../../ipc/wsl/wsl-move-phone-hold-at-launch'
import { initDataPath } from '../../persistence/loading-store/user-data-path'
import { wslMoveCutoverFixture } from '../../persistence/__fixtures__/wsl-mover/wsl-move-cutover-fixture'
import { seedWslMoveCutover } from '../../persistence/__fixtures__/wsl-mover/wsl-move-journal-seeding'
import { loadWslMoveFence } from '../../persistence/moving-wsl-projects/quiescence/wsl-move-scope-guard'
import { execTimeout } from '../../ssh/remote-exec/exec-timeout.test-support'
import { resetWslBridgeOfflineForTests, wslBridgeOffline } from './wsl-bridge-offline'
import { resolveMainWslBridgeOffline } from './wsl-bridge-offline-main-resolve'
import { noteWslBridgeOfflineAtLaunch, wslBridgeOfflineState } from './wsl-bridge-offline-rollout'
import {
  loadWslHostSetupFailures,
  noteWslDriveConversion,
  noteWslHostSetUp,
  noteWslHostAddResult,
  noteWslHostSetupError,
  noteWslMoveOpenWork,
  noteWslMoveOpenWorkGone,
  noteWslMovesRead,
  noteWslMoveStopped,
  wslBridgeHoldReasons,
  type WslBridgeProjectRoots,
  type WslHostSetupAttempt
} from './setup-failures/wsl-host-setup-failures'
import type {
  WslMoveOrchestratorRecord,
  WslMoveOrchestratorState
} from '#shared/wsl-move/wsl-move-orchestrator-types'
import type {
  WslMoveBlocker,
  WslMoveBlockerAction,
  WslMoveBlockerKind,
  WslMoveRefusal,
  WslMoveResult
} from '#shared/wsl-move/wsl-move-driver-types'
import type {
  WslDriveUncConversionBlocker,
  WslDriveUncConversionResult
} from '#shared/wsl-move/wsl-drive-unc-conversion-types'
import { notingGivenBack, notingLeftBehind } from '../../ipc/wsl/wsl-move-left-behind-hold'
import { noteDriveConversionResult } from '../../ipc/wsl/wsl-drive-conversion-refused-hold'
import {
  holdingForOpenWork,
  noteUserMoveResult,
  notingUserMove,
  notingUsersStart
} from '../../ipc/wsl/wsl-move-user-failed-hold'
import {
  holdOnlineForStoppedMoves,
  noteSavedStoppedMoves
} from '../../ipc/wsl/wsl-move-stopped-hold-online'
import {
  fakePorts,
  ready
} from '../../persistence/moving-wsl-projects/orchestration/wsl-move-orchestrator.test-support'
import { WslMoveOrchestrator } from '../../persistence/moving-wsl-projects/wsl-move-orchestrator'
import { createWslMoveOrchestratorStore } from '../../persistence/moving-wsl-projects/orchestration/wsl-move-orchestrator-store'
import {
  rememberWslMappedDriveAbsent,
  rememberWslMappedDriveFailure,
  rememberWslMappedDriveRead
} from '../filesystem/wsl-mapped-drive-last-known'
import { lastKnownWslMappedDrives } from '../filesystem/wsl-mapped-drive-last-known-read'
import { WslDistroVersion1Error } from '../discovery/wsl-distro-unsupported'
import { WslOrcadConnectionSupersededError } from '../orcad/connection/wsl-orcad-connection-errors'
import type * as RegistryId from '../discovery/wsl-distro-registry-id'
import type * as DistroGate from '../discovery/wsl-background-distro-gate'
import type * as FailuresFile from './setup-failures/wsl-host-setup-failures-file'
import {
  computer,
  DAY,
  leaving,
  moved,
  oneOfTwo,
  rootsOf,
  moveIn,
  NOTHING_NEW,
  NOW,
  phone,
  REPO
} from './wsl-bridge-offline.test-support'
import {
  noteWslMoveAutoMoveAtLaunch,
  resetWslMoveAutoMoveForTests
} from './wsl-move-auto-move-policy'

const platform = Object.getOwnPropertyDescriptor(process, 'platform')!
let userData: string
let projects: string[] = []
const wsl = vi.hoisted((): { running: string[]; registered: string[] | null } => ({
  running: [],
  registered: null
}))
vi.mock('../discovery/wsl-background-distro-gate', async (importOriginal) => ({
  ...(await importOriginal<typeof DistroGate>()),
  readSettledConfirmedRunningWslDistros: async () => ({
    status: 'confirmed',
    distros: wsl.running
  })
}))
vi.mock('../discovery/wsl-distro-registry-id', async (importOriginal) => ({
  ...(await importOriginal<typeof RegistryId>()),
  readWslDistroRegistrations: async () =>
    wsl.registered?.map((distro) => ({ id: distro, distro, version: 2 })) ?? null
}))
const saves = vi.hoisted((): { last: Promise<void>; disk: Promise<void> | null } => ({
  last: Promise.resolve(),
  disk: null
}))
vi.mock('./setup-failures/wsl-host-setup-failures-file', async (importOriginal) => {
  const file = await importOriginal<typeof FailuresFile>()
  return {
    ...file,
    writeWslHostSetupFailures: (...args: Parameters<typeof file.writeWslHostSetupFailures>) =>
      (saves.last = saves.disk
        ? saves.disk.then(() => file.writeWslHostSetupFailures(...args))
        : file.writeWslHostSetupFailures(...args))
  }
})

/** A real launch is a new process, so no save of the last one is still to come. */
async function lastLaunchSaved(): Promise<void> {
  let seen: Promise<void> | null = null
  while (seen !== saves.last) {
    seen = saves.last
    await seen
    await new Promise((resolve) => setImmediate(resolve))
  }
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW })
  userData = mkdtempSync(join(tmpdir(), 'orca-offline-hold-'))
  installFakeAppEnvironment({ getPath: () => userData })
  initDataPath()
  Object.defineProperty(process, 'platform', { value: 'win32' })
})
afterEach(() => {
  projects = []
  wsl.registered = null
  vi.useRealTimers()
  Object.defineProperty(process, 'platform', platform)
  resetWslBridgeOfflineForTests()
  resetWslMoveAutoMoveForTests()
  rmSync(userData, { recursive: true, force: true })
})

async function launch(
  percent = 100,
  // The results below name the one project there is, or none.
  roots: WslBridgeProjectRoots = (except = []) => (except.length > 0 ? [] : projects)
): Promise<void> {
  await lastLaunchSaved()
  const hostSetupFailed = loadWslHostSetupFailures(userData, roots)
  noteWslMoveAutoMoveAtLaunch(100, true)
  noteWslBridgeOfflineAtLaunch({ percent })
  await resolveMainWslBridgeOffline(
    { getSettings: () => ({ experimentalWslHosts: true }) },
    {
      serveMode: false,
      phoneHoldsMoves: () => phoneHoldsWslMoves(userData),
      hostSetupFailed
    }
  )
}

/** A move took all of them, or found that an earlier one had. */
function movedOut(distro: string, result: WslMoveResult = moved('m')): void {
  const all = projects
  projects = all.filter((path) => !path.includes(distro))
  notingLeftBehind(distro, result)
  projects = all
}

const nextLaunch = async () => {
  await launch()
  return wslBridgeOfflineState()
}

// Such a phone holds Orca's own moves, so offline projects would stay offline.
it.each([
  ['no paired device', () => null, true],
  ['a phone paired directly', () => [{ ...phone(NOW), parentDeviceId: undefined }], true],
  ['a phone of another computer', () => [computer, phone(NOW)], false],
  ['such a phone unseen for 31 days', () => [computer, phone(NOW - 31 * DAY)], true],
  ['a damaged device list', () => 'damaged', false],
  ['one damaged row in the list', () => [computer, 'damaged'], false]
])('with %s', async (_name, devices, offline) => {
  const saved = devices()
  if (saved) {
    writeFileSync(join(userData, 'orca-devices.json'), JSON.stringify(saved))
  }
  await launch()
  expect(wslBridgeOffline()).toBe(offline)
  expect(wslBridgeOfflineState()).toBe(offline ? 'on' : 'phone_hold')
})

const noFileModes = platform.value === 'win32' || process.getuid?.() === 0

it.skipIf(noFileModes)('with a device list it may not read', async () => {
  writeFileSync(join(userData, 'orca-devices.json'), '[]', { mode: 0o000 })
  await launch()
  expect(wslBridgeOffline()).toBe(false)
})

// The pairing server then loads no device list, which holds the moves for up to a month.
it.skipIf(noFileModes).each([
  ['today', NOW, false],
  ['31 days ago', NOW - 31 * DAY, true]
])('with a pairing key unreadable since %s', async (_name, since, offline) => {
  writeFileSync(join(userData, 'orca-devices.json'), '[]')
  writeFileSync(join(userData, 'orca-e2ee-keypair.json'), '{}', { mode: 0o000 })
  writeFileSync(join(userData, 'wsl-move-phone-hold.json'), JSON.stringify({ unreadable: since }))
  await launch()
  expect(wslBridgeOffline()).toBe(offline)
})

const ADD = { adding: true }
const NO_NODE = new Error('could not download Node')
it('comes back online for the run and the next launch once a host fails to set up', async () => {
  projects = [REPO]
  wsl.running = ['Ubuntu']
  expect(await nextLaunch()).toBe('on')
  // A saved host an update broke: not ready since this launch.
  await noteWslHostSetupError('Ubuntu', NO_NODE, {})
  expect(wslBridgeOfflineState()).toBe('setup_hold')

  expect(await nextLaunch()).toBe('setup_hold')
  await noteWslHostSetUp('ubuntu')
  expect(wslBridgeOffline()).toBe(false)

  expect(await nextLaunch()).toBe('on')
})

it('comes back online only once the next launch would know, or the disk is stuck', async () => {
  projects = [REPO]
  await launch()
  const disk = Promise.withResolvers<void>()
  saves.disk = disk.promise
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'], now: NOW })
  try {
    let settled = false
    const noted = noteWslMoveStopped('Ubuntu', 'attempts_exhausted').then(() => (settled = true))
    await vi.advanceTimersByTimeAsync(2900)
    expect(wslBridgeOfflineState()).toBe('on')
    await vi.advanceTimersByTimeAsync(200)
    await vi.waitFor(() => expect(wslBridgeOfflineState()).toBe('setup_hold'))
    await vi.waitFor(() => expect(settled).toBe(true))
    disk.resolve()
    await noted
  } finally {
    disk.resolve()
    saves.disk = null
  }
})

it('remembers a failure from before the rollout reached this install', async () => {
  projects = [REPO]
  wsl.running = ['Ubuntu']
  await launch(0)
  await noteWslHostSetupError('Ubuntu', NO_NODE, ADD)
  expect(wslBridgeOfflineState()).toBe('off')
  await launch(100)
  expect(wslBridgeOfflineState()).toBe('setup_hold')
  wsl.registered = ['Debian']
  await launch(100)
  expect(wslBridgeOfflineState()).toBe('on')
})

it.each<[string, string[], unknown, WslHostSetupAttempt, string[]]>([
  ['a stopped distro', [], NO_NODE, ADD, [REPO]],
  ['a removed host', ['Ubuntu'], NO_NODE, { ...ADD, stillWanted: () => false }, [REPO]],
  ['a closed connect', ['Ubuntu'], new WslOrcadConnectionSupersededError('x'), ADD, [REPO]],
  ['a WSL 1 distro', ['Ubuntu'], new WslDistroVersion1Error('Ubuntu'), ADD, [REPO]],
  ['a set-up the computer slept through', ['Ubuntu'], await execTimeout(DAY / 24), ADD, [REPO]],
  ['a distro without bridge projects', ['Ubuntu'], NO_NODE, ADD, []]
])('stays offline after %s', async (_name, running, error, attempt, roots) => {
  projects = roots
  wsl.running = running
  await launch()
  await noteWslHostSetupError('Ubuntu', error, attempt)
  expect(wslBridgeOfflineState()).toBe('on')
  expect(await nextLaunch()).toBe('on')
})

it('drops a failure still being checked when the host comes up, and later lost connections', async () => {
  projects = [REPO]
  wsl.running = ['Ubuntu']
  await launch()
  await Promise.all([noteWslHostSetupError('Ubuntu', NO_NODE, ADD), noteWslHostSetUp('Ubuntu')])
  await noteWslHostSetupError('Ubuntu', NO_NODE, {})
  expect(wslBridgeOfflineState()).toBe('on')
  expect(await nextLaunch()).toBe('on')
})

const savedFailures = () => readFileSync(join(userData, 'wsl-host-setup-failures.json'), 'utf8')

// The move never takes such a project, so offline it would stay unusable for good.
it('stays online for a project a move left behind, until none is left', async () => {
  projects = [REPO]
  await launch()
  notingLeftBehind('Ubuntu', leaving('mixed-locations'))
  await vi.waitFor(() => expect(wslBridgeOfflineState()).toBe('setup_hold'))
  expect(await wslBridgeHoldReasons()).toEqual(['left_mixed_locations'])
  // Neither a host that comes up nor a result for picked projects says nothing is left.
  await noteWslHostSetUp('Ubuntu')
  notingLeftBehind('Ubuntu', NOTHING_NEW)
  expect(await nextLaunch()).toBe('setup_hold')

  notingLeftBehind('Ubuntu', leaving('folder-not-in-distro'))
  await vi.waitFor(async () => expect(await wslBridgeHoldReasons()).toEqual([]))
  await vi.waitFor(() => expect(savedFailures()).toBe('{}'))
  expect(await nextLaunch()).toBe('on')
})

// A move keeps its local rows, so the bridge would never go offline again.
it("ends every hold once the user's own moves or a removal leave no project", async () => {
  const repo = (id: string) => ({ id, path: `${REPO}-${id}`, displayName: id, badgeColor: '#000' })
  let repos = ['a', 'b', 'c'].map((id) => ({ ...repo(id), addedAt: 0 }))
  const roots = rootsOf(() => repos)
  const parked = moveIn({ kind: 'parked', reason: 'manifest-too-large' })
  const moves = holdOnlineForStoppedMoves(createWslMoveOrchestratorStore(userData))
  const userMoves = (id: string, supersedesMigrationId?: string) => {
    const extra = supersedesMigrationId ? { supersedesMigrationId } : {}
    seedWslMoveCutover(userData, wslMoveCutoverFixture(id, 'retained', extra, { repoIds: [id] }))
    notingLeftBehind('Ubuntu', moved(id))
  }
  loadWslMoveFence(userData)
  await launch(100, roots)
  moves.save(parked)
  notingLeftBehind('Ubuntu', leaving('mixed-locations'))
  await vi.waitFor(() => expect(savedFailures()).toContain('left:ubuntu'))

  userMoves('a')
  // Writes queue: once these two are saved, anything the move ended is too.
  await noteWslMoveOpenWork('Ubuntu', ['stuck'])
  await noteWslMoveOpenWorkGone('Ubuntu')
  expect(savedFailures()).toContain('left:ubuntu')
  await launch(100, roots)
  expect(wslBridgeOfflineState()).toBe('setup_hold')

  repos = repos.filter(({ id }) => id !== 'b')
  userMoves('c', 'a')
  await vi.waitFor(() => expect(savedFailures()).toBe('{}'))
  // The orchestrator's record stays parked and is told again.
  moves.save(parked)
  await noteWslMoveStopped('Ubuntu', 'stuck')
  expect(savedFailures()).toBe('{}')
  await launch(100, roots)
  expect(wslBridgeOfflineState()).toBe('on')
})

// The app may close before the move that takes them again starts.
it('stays online for projects given back for a new host, until the next check', async () => {
  const stateWith = async (roots: string[], registered: string[]) => {
    projects = roots
    wsl.registered = registered
    await launch()
    return wslBridgeOfflineState()
  }
  const given = { distroGuid: 'g', left: [] }
  const giveBack = () =>
    notingGivenBack('Ubuntu', { ...given, kind: 'released', remaining: null, automations: [] })
  expect(await stateWith([REPO], ['Ubuntu'])).toBe('on')
  notingGivenBack('Ubuntu', { ...given, kind: 'held' })
  expect(await wslBridgeHoldReasons()).toEqual([])
  giveBack()
  await vi.waitFor(() => expect(savedFailures()).toContain('left_given_back'))
  expect(await stateWith([REPO], ['Debian'])).toBe('on')
  expect(await stateWith([], ['Ubuntu'])).toBe('on')
  expect(await stateWith([REPO], ['Ubuntu'])).toBe('setup_hold')

  notingLeftBehind('Ubuntu', ready('Ubuntu'))
  await vi.waitFor(() => expect(savedFailures()).toBe('{}'))
  expect(await stateWith([REPO], ['Ubuntu'])).toBe('on')

  // What an earlier move left isn't ended with it.
  notingLeftBehind('Ubuntu', leaving('saved-state-blocked'))
  giveBack()
  await vi.waitFor(() => expect(savedFailures()).toContain('left_given_back'))
  notingLeftBehind('Ubuntu', ready('Ubuntu'))
  await vi.waitFor(() => expect(savedFailures()).not.toContain('left_given_back'))
  expect(await stateWith([REPO], ['Ubuntu'])).toBe('setup_hold')
})

// Offline from the next launch, a mapped drive's project would show offline once Windows answers.
it('stays online while Windows has not said where a project drive leads', async () => {
  lastKnownWslMappedDrives.clear()
  projects = ['W:\\home\\u\\repo']
  await launch()
  await noteWslMoveStopped('Ubuntu', 'stuck')
  notingLeftBehind('Ubuntu', moved('a'))
  await noteWslMoveOpenWork('Ubuntu', ['stuck'])
  await noteWslMoveOpenWorkGone('Ubuntu')
  expect(savedFailures()).toContain('move:ubuntu')

  const stateWith = async (answer: () => unknown) => {
    lastKnownWslMappedDrives.clear()
    answer()
    await launch()
    return wslBridgeOfflineState()
  }
  expect(await stateWith(() => null)).toBe('setup_hold')
  expect(await stateWith(() => rememberWslMappedDriveFailure('W', 1))).toBe('setup_hold')
  expect(await stateWith(() => rememberWslMappedDriveAbsent('W', 1))).toBe('on')
  expect(await stateWith(() => rememberWslMappedDriveRead('W', '\\\\nas\\work', 1))).toBe('on')
  const share = (distro: string) => `\\\\wsl.localhost\\${distro}`
  expect(await stateWith(() => rememberWslMappedDriveRead('W', share('Debian'), 1))).toBe('on')
  expect(await stateWith(() => rememberWslMappedDriveRead('W', share('Ubuntu'), 1))).toBe(
    'setup_hold'
  )
  lastKnownWslMappedDrives.clear()
})

// Brought back once with "Use on this computer again": the host keeps its copy, so no move takes it.
it('stays online for a project the host already holds, also after an earlier hold', async () => {
  projects = [REPO]
  await launch()
  await noteWslMoveStopped('Ubuntu', 'stuck')
  const heldByHost = [{ kind: 'repo' as const, id: 'r' }]
  notingLeftBehind('Ubuntu', { ...NOTHING_NEW, heldByHost })
  await vi.waitFor(async () =>
    expect(await wslBridgeHoldReasons()).toEqual(['stuck', 'left_held_by_host'])
  )
  expect(await nextLaunch()).toBe('setup_hold')

  movedOut('Ubuntu', NOTHING_NEW)
  await vi.waitFor(() => expect(savedFailures()).toBe('{}'))
  expect(await nextLaunch()).toBe('on')
})

// Automatic steps wait for as long as these can't be read.
it.each([
  ['a file from a newer build', { version: 2, distros: {} }],
  [
    'a record from a newer build',
    { version: 1, distros: { 'local-wsl:ubuntu': { distro: 'Ubuntu', state: { kind: 'new' } } } }
  ]
])('stays online for %s until it can be read', async (_name, saved) => {
  const path = join(userData, 'wsl-move-orchestrator.json')
  projects = [REPO]
  writeFileSync(path, JSON.stringify(saved))
  await launch()
  holdOnlineForStoppedMoves(createWslMoveOrchestratorStore(userData)).load()
  await vi.waitFor(() => expect(wslBridgeOfflineState()).toBe('setup_hold'))
  await vi.waitFor(() => expect(savedFailures()).toContain('move_state_'))
  expect(await nextLaunch()).toBe('setup_hold')

  writeFileSync(path, JSON.stringify({ version: 1, distros: {} }))
  holdOnlineForStoppedMoves(createWslMoveOrchestratorStore(userData)).load()
  await vi.waitFor(() => expect(savedFailures()).toBe('{}'))
  expect(await nextLaunch()).toBe('on')
})

// Orca parked it, not the user, and nothing moves it by itself.
it('stays online after a damaged file of moves, until the user declines', async () => {
  projects = [REPO]
  wsl.registered = ['Ubuntu']
  const path = join(userData, 'wsl-move-orchestrator.json')
  writeFileSync(path, 'damaged')
  await launch()
  const moves = holdOnlineForStoppedMoves(createWslMoveOrchestratorStore(userData))
  // Set aside, and Orca quit before it listed the distros: the empty file left says nothing.
  moves.load()
  await vi.waitFor(() => expect(savedFailures()).toContain('unreadable'))
  await noteSavedStoppedMoves(userData)
  expect(await nextLaunch()).toBe('setup_hold')
  // Nor does no file, when that one couldn't be written.
  rmSync(path)
  await noteSavedStoppedMoves(userData)
  expect(await nextLaunch()).toBe('setup_hold')
  writeFileSync(path, 'damaged')
  const orchestrator = new WslMoveOrchestrator(
    fakePorts({ ...moves, listKnownDistros: async () => ['Ubuntu'] })
  )
  await orchestrator.trigger('Ubuntu', 'connect')
  await vi.waitFor(async () => expect(await wslBridgeHoldReasons()).toEqual(['move_state_lost']))
  await vi.waitFor(() => expect(savedFailures()).not.toContain('unreadable'))
  expect(await nextLaunch()).toBe('setup_hold')

  await orchestrator.userAction('Ubuntu', 'decline')
  await vi.waitFor(() => expect(savedFailures()).toBe('{}'))
  expect(await nextLaunch()).toBe('on')
  orchestrator.dispose()
})

// The host is up, so only a move that leaves nothing may end this hold.
it('stays online for a move Orca stopped trying, until one finishes', async () => {
  projects = [REPO]
  const store = createWslMoveOrchestratorStore(userData)
  store.save(moveIn({ kind: 'parked', reason: 'manifest-too-large' }))
  expect(await nextLaunch()).toBe('on')
  // Stopped by an older build: heard when the saved moves load.
  const moves = holdOnlineForStoppedMoves(store)
  moves.load()
  await vi.waitFor(() => expect(wslBridgeOfflineState()).toBe('setup_hold'))
  await noteWslHostSetUp('Ubuntu')
  expect(await nextLaunch()).toBe('setup_hold')

  movedOut('Ubuntu', NOTHING_NEW)
  await vi.waitFor(() =>
    expect(readFileSync(join(userData, 'wsl-host-setup-failures.json'), 'utf8')).toBe('{}')
  )
  expect(await nextLaunch()).toBe('on')
})

it.each<WslMoveOrchestratorState>([
  { kind: 'parked', reason: 'path-conflict' },
  { kind: 'parked', reason: 'stuck' },
  { kind: 'backoff', nextAttemptAt: NOW, reason: 'wsl_move_window_unavailable', waits: 30 },
  // An older build's record, which counted only its backoff.
  { kind: 'backoff', nextAttemptAt: NOW, reason: 'broken', retries: 4 }
])('comes back online for a move in %j', async (state) => {
  projects = [REPO]
  await launch()
  holdOnlineForStoppedMoves(createWslMoveOrchestratorStore(userData)).save(moveIn(state))
  // The state follows a real file write, which took over a second on a loaded machine.
  await vi.waitFor(() => expect(wslBridgeOfflineState()).toBe('setup_hold'), 5_000)
})

it.each<WslMoveOrchestratorState>([
  { kind: 'parked', reason: 'declined' },
  { kind: 'parked', reason: 'not-now', until: NOW + DAY },
  { kind: 'backoff', nextAttemptAt: NOW, reason: 'wsl_move_window_unavailable', waits: 29 },
  { kind: 'backoff', nextAttemptAt: NOW, reason: 'wsl_move_already_in_flight', waits: 40 },
  { kind: 'backoff', nextAttemptAt: NOW, reason: 'wsl_move_host_update_required', retries: 1 }
])('stays offline for a move in %j', async (state) => {
  projects = [REPO]
  await launch()
  holdOnlineForStoppedMoves(createWslMoveOrchestratorStore(userData)).save(moveIn(state))
  // Saved after anything that move could have noted.
  await noteWslMoveStopped('Debian', 'attempts_exhausted')
  expect(wslBridgeOfflineState()).toBe('on')
})

// A lasting hold for a passing state would keep an install on the bridge for good.
it('holds for open work until the move finishes, and for unreadable Git until a newer check', async () => {
  projects = [REPO]
  await launch()
  const moves = holdOnlineForStoppedMoves(createWslMoveOrchestratorStore(userData))
  const work = (kind: WslMoveBlockerKind, ...actions: WslMoveBlockerAction[]) =>
    moves.save(moveIn({ kind: 'deferred', rechecks: 0, blockers: [{ kind, ids: ['a'], actions }] }))
  const reasons = (...expected: string[]) =>
    vi.waitFor(async () => expect(await wslBridgeHoldReasons()).toEqual(expected))
  // A terminal that is still starting.
  work('unverifiable', 'wait')
  await noteWslMoveStopped('Debian', 'stuck')
  expect(wslBridgeOfflineState()).toBe('on')

  work('unverifiable', 'wait', 'skip-project')
  await reasons('blocked_unverifiable')
  await vi.waitFor(() => expect(wslBridgeOfflineState()).toBe('setup_hold'))
  work('process-running', 'end', 'skip-project')
  await reasons('blocked_process_running')
  // The move starts, but nothing says yet that it gets through.
  moves.save(moveIn({ kind: 'moving' }))
  expect(await nextLaunch()).toBe('setup_hold')
  movedOut('Ubuntu')
  await reasons()

  const refused = ['git-unreadable', 'mixed-locations'].map((reason) => ({
    kind: 'repo' as const,
    id: 'r',
    reason
  }))
  notingLeftBehind('Ubuntu', { ...NOTHING_NEW, refused })
  await reasons('left_mixed_locations', 'left_git_unreadable')
  notingLeftBehind('Ubuntu', oneOfTwo)
  notingLeftBehind('Ubuntu', ready('Ubuntu'))
  await reasons('left_mixed_locations')
  notingLeftBehind('Ubuntu', { ...NOTHING_NEW, refused: refused.slice(0, 1) })
  await reasons('left_git_unreadable')
  notingLeftBehind('Ubuntu', ready('Ubuntu'))
  await reasons()
})

// Orca never tries such a distro, so a saved hold would keep the install on the bridge for good.
it.each<Partial<WslMoveOrchestratorRecord>>([
  { answer: { choice: 'not-asked' } },
  { answer: { choice: 'not-now', until: NOW + DAY } },
  { state: { kind: 'parked', reason: 'declined', cause: 'removed' } },
  { state: { kind: 'parked', reason: 'removal-pending' } },
  { state: { kind: 'distro-replaced' } }
])(
  'holds for open work or a silent window only for this run once the move is left to the user: %j',
  async (left) => {
    projects = [REPO]
    await launch()
    const moves = holdOnlineForStoppedMoves(createWslMoveOrchestratorStore(userData))
    const blockers: WslMoveBlocker[] = [
      { kind: 'process-running', ids: ['a'], actions: ['end', 'skip-project'] }
    ]
    const [[key, own]] = moveIn({ kind: 'deferred', rechecks: 0, blockers })
    const record = { ...own, ...left }
    const check = { ...ready('Ubuntu'), blockers }
    expect(await holdingForOpenWork('Ubuntu', check, record)).toHaveProperty('usableUntilRestart')
    expect(wslBridgeOfflineState()).toBe('setup_hold')
    expect(await nextLaunch()).toBe('on')

    // Found by Orca's own check, before the user answered.
    moves.save(new Map([[key, own]]))
    await vi.waitFor(() => expect(savedFailures()).toContain('blocked_process_running'))
    expect(await holdingForOpenWork('Ubuntu', check, own)).not.toHaveProperty('usableUntilRestart')
    moves.save(new Map([[key, record]]))
    await vi.waitFor(() => expect(savedFailures()).toBe('{}'))
    expect(wslBridgeOfflineState()).toBe('setup_hold')
    expect(await nextLaunch()).toBe('on')

    const reason = 'wsl_move_window_unavailable'
    moves.save(moveIn({ kind: 'backoff', nextAttemptAt: NOW, reason, waits: 30 }))
    await vi.waitFor(() => expect(savedFailures()).toContain('window_unavailable'))
    moves.save(new Map([[key, record]]))
    await vi.waitFor(() => expect(savedFailures()).toBe('{}'))
    expect(await nextLaunch()).toBe('on')

    // A move that fails for good leaves the user no way to bring the projects back.
    moves.save(moveIn({ kind: 'parked', reason: 'manifest-too-large' }))
    moves.save(moveIn({ kind: 'backoff', nextAttemptAt: NOW, reason, waits: 30 }))
    moves.save(new Map([[key, record]]))
    expect(await nextLaunch()).toBe('setup_hold')
  }
)

it('stays offline for a stopped move of a distro that is not installed', async () => {
  projects = [REPO, REPO.replace('Ubuntu', 'Debian')]
  wsl.registered = ['Debian']
  await launch()
  await noteWslMoveStopped('Ubuntu', 'stuck')
  expect(wslBridgeOfflineState()).toBe('on')
  // Telemetry counts only what would hold.
  expect(await wslBridgeHoldReasons()).toEqual([])
  await noteWslMoveStopped('Debian', 'path_conflict')
  expect(wslBridgeOfflineState()).toBe('setup_hold')
  expect(await wslBridgeHoldReasons()).toEqual(['path_conflict'])
  wsl.registered = null
  expect(await wslBridgeHoldReasons()).toEqual(['path_conflict', 'stuck'])
})

it('ignores an Add of a distro that is not installed', async () => {
  projects = [REPO]
  wsl.registered = ['Debian']
  await launch()
  noteWslHostAddResult('Ubuntu', { ok: false, kind: 'unsupported-distro', message: '' })
  noteWslHostAddResult('Debian', { ok: false, kind: 'unsupported-distro', message: '' })
  await vi.waitFor(() =>
    expect(existsSync(join(userData, 'wsl-host-setup-failures.json'))).toBe(true)
  )
  expect(wslBridgeOfflineState()).toBe('on')
})

// One distro's new result must not lose that the other may have failed.
it('stays online after a damaged file of failures, until each distro has a new result', async () => {
  projects = [REPO, REPO.replace('Ubuntu', 'Debian'), REPO.replace('Ubuntu', 'Removed')]
  wsl.registered = ['Ubuntu', 'Debian']
  writeFileSync(join(userData, 'wsl-host-setup-failures.json'), 'damaged')
  const unlisted = loadWslHostSetupFailures(userData, () => {
    throw new Error('projects unreadable')
  })
  expect(await unlisted()).toBe(true)
  expect(await nextLaunch()).toBe('setup_hold')
  // Only some of its projects.
  notingLeftBehind('Ubuntu', { ...oneOfTwo, refused: leaving('saved-state-blocked').refused ?? [] })
  await vi.waitFor(() => expect(savedFailures()).toContain('left:ubuntu'))
  await lastLaunchSaved()
  expect(savedFailures()).not.toContain('known')
  movedOut('Ubuntu', NOTHING_NEW)
  await vi.waitFor(() => expect(savedFailures()).toContain('"known":["ubuntu"]'))
  expect(await nextLaunch()).toBe('setup_hold')

  // A host that comes up doesn't say whether its move got through.
  await noteWslHostSetUp('Debian')
  expect(await nextLaunch()).toBe('setup_hold')
  movedOut('Debian', NOTHING_NEW)
  await vi.waitFor(() => expect(savedFailures()).toContain('"known":["ubuntu","debian"]'))
  expect(await nextLaunch()).toBe('on')

  // Installed again: it never had a result.
  wsl.registered.push('Removed')
  expect(await nextLaunch()).toBe('setup_hold')
  movedOut('Removed', NOTHING_NEW)
  await vi.waitFor(() => expect(savedFailures()).toBe('{}'))
  expect(await nextLaunch()).toBe('on')
})

// The user answered this distro, so Orca never tries it and nothing else tells of the failure.
it("stays online after the user's own move failed, until one leaves nothing", async () => {
  projects = [REPO]
  await launch()
  const fail = (code: WslMoveRefusal['code'], hostFailure?: WslMoveRefusal['hostFailure']) =>
    noteUserMoveResult('Ubuntu', { outcome: 'refused', code, hostFailure }, true)
  const failCheck = (code: WslMoveRefusal['code']) =>
    noteUserMoveResult('Ubuntu', { outcome: 'refused', code }, false)
  fail('wsl_move_cancelled')
  fail('wsl_move_already_running')
  fail('wsl_move_already_in_flight')
  fail('wsl_move_scope_changed')
  fail('wsl_move_distro_unverified')
  // A host that ends by itself or needs the user, one lost with its distro, or WSL 1.
  fail('wsl_move_host_unavailable', 'install_locked')
  wsl.running = []
  await fail('wsl_move_host_unavailable', 'no_answer')
  fail('wsl_move_host_unavailable', 'distro_unsupported')
  await noteWslMoveStopped('Debian', 'stuck')
  expect(await wslBridgeHoldReasons()).toEqual([])
  expect(wslBridgeOfflineState()).toBe('on')

  // Too large to move: Move can't even be clicked. Only a check of the whole distro ends it.
  failCheck('wsl_move_export_incomplete')
  await vi.waitFor(() => expect(wslBridgeOfflineState()).toBe('setup_hold'))
  notingLeftBehind('Ubuntu', oneOfTwo)
  expect(await nextLaunch()).toBe('setup_hold')
  notingLeftBehind('Ubuntu', ready('Ubuntu'))
  await vi.waitFor(() => expect(savedFailures()).not.toContain('ubuntu'))
  expect(await nextLaunch()).toBe('on')

  // Also refused after the terminals were paused, which a check doesn't try.
  fail('wsl_move_manifest_too_large')
  await vi.waitFor(() => expect(wslBridgeOfflineState()).toBe('setup_hold'))
  notingLeftBehind('Ubuntu', ready('Ubuntu'))
  expect(await wslBridgeHoldReasons()).toEqual(['user_move_failed'])
  notingLeftBehind('Ubuntu', moved('a'))
  expect(await nextLaunch()).toBe('setup_hold')

  movedOut('Ubuntu')
  await vi.waitFor(() => expect(savedFailures()).toBe('{}'))
  expect(await nextLaunch()).toBe('on')
})

// Orca never tries a distro after Not now, so nothing else tells of a check that only throws.
it.each<[string, Error, string[], boolean, boolean?]>([
  ['a dropped call', new Error('connection lost'), ['Ubuntu'], true],
  ['a dropped call, after Move', new Error('connection lost'), ['Ubuntu'], true, true],
  ['a silent window, not started', new Error('wsl_move_window_unavailable'), [], true],
  ['a distro left stopped', new Error('connection lost'), [], false],
  ['a connect the user ended', new WslOrcadConnectionSupersededError('x'), ['Ubuntu'], false]
])("after the user's try throws: %s", async (_name, error, running, holds, started = false) => {
  projects = [REPO]
  wsl.running = running
  await launch()
  const check = (stillWanted: () => boolean) =>
    notingUserMove('Ubuntu', started, () => Promise.reject(error), stillWanted)
  await expect(check(() => false)).rejects.toBe(error)
  // Withdrawn while it was asked whether the distro runs.
  let asked = 0
  await expect(check(() => asked++ === 0)).rejects.toBe(error)
  expect(wslBridgeOfflineState()).toBe('on')
  // Back before the dialog shows the error.
  await expect(check(() => true)).rejects.toBe(error)
  expect(wslBridgeOfflineState()).toBe(holds ? 'setup_hold' : 'on')
  expect(await nextLaunch()).toBe(holds ? 'setup_hold' : 'on')

  notingLeftBehind('Ubuntu', ready('Ubuntu'))
  expect(await nextLaunch()).toBe(started ? 'setup_hold' : 'on')
  movedOut('Ubuntu')
  expect(await nextLaunch()).toBe('on')
})

it.each<[NonNullable<WslMoveRefusal['hostFailure']>, boolean]>([
  ['contact_lost', false],
  ['no_answer', true],
  ['disk', false],
  ['disk', true]
])('stays online after %s, until a check passes; after Move: %s', async (hostFailure, started) => {
  projects = [REPO]
  wsl.running = ['Ubuntu']
  await launch()
  const code = 'wsl_move_host_unavailable'
  await notingUserMove('Ubuntu', started, async () => ({ outcome: 'refused', code, hostFailure }))
  // Back before the dialog shows the refusal.
  expect(wslBridgeOfflineState()).toBe('setup_hold')
  expect(await nextLaunch()).toBe('setup_hold')
  // Together too large: it says nothing of the projects left for a later move.
  notingLeftBehind('Ubuntu', { ...ready('Ubuntu'), later: [{ kind: 'repo', id: 'r2' }] })
  expect(await nextLaunch()).toBe('setup_hold')
  notingLeftBehind('Ubuntu', ready('Ubuntu'))
  expect(await nextLaunch()).toBe(started ? 'setup_hold' : 'on')
  movedOut('Ubuntu')
  expect(await nextLaunch()).toBe('on')
})

// Read only with the orchestrator, a restored agent's start could be refused first, for good.
it.each<[string, Partial<WslMoveOrchestratorRecord>, boolean]>([
  ['parked', { state: { kind: 'parked', reason: 'manifest-too-large' } }, true],
  ['failed twice a day apart', { failing: { tries: 2, since: NOW - DAY, last: NOW } }, true],
  ['failed twice within a day', { failing: { tries: 2, since: NOW - DAY + 1, last: NOW } }, false]
])('knows at launch of a move that an older build saved as %s', async (_name, saved, holds) => {
  projects = [REPO]
  const [[key, record]] = moveIn({ kind: 'backoff', nextAttemptAt: NOW, reason: 'x', retries: 1 })
  createWslMoveOrchestratorStore(userData).save(new Map([[key, { ...record, ...saved }]]))
  expect(await nextLaunch()).toBe('on')
  await noteSavedStoppedMoves(userData)
  await vi.waitFor(async () => expect(await wslBridgeHoldReasons()).toHaveLength(holds ? 1 : 0))
  expect(await nextLaunch()).toBe(holds ? 'setup_hold' : 'on')
})

it('ends the hold for a move that keeps failing only once a check passed', async () => {
  projects = [REPO]
  await launch()
  const moves = holdOnlineForStoppedMoves(createWslMoveOrchestratorStore(userData))
  const [[key, record]] = moveIn({ kind: 'backoff', nextAttemptAt: NOW, reason: 'x' })
  type Failing = Pick<NonNullable<WslMoveOrchestratorRecord['failing']>, 'checks' | 'passed'>
  const save = (tries: number, state = record.state, more: Failing = {}) =>
    moves.save(
      new Map([
        [key, { ...record, state, failing: { tries, since: NOW - DAY, last: NOW, ...more } }]
      ])
    )
  save(2, record.state, { checks: true })
  await vi.waitFor(() => expect(savedFailures()).toContain('checks_keep_failing'))
  // Not now alone proves nothing, nor does a host that only answered.
  save(2, { kind: 'parked', reason: 'not-now' })
  save(0, { kind: 'parked', reason: 'not-now' })
  expect(await nextLaunch()).toBe('setup_hold')
  save(0, { kind: 'parked', reason: 'not-now' }, { passed: 'check' })
  await vi.waitFor(() => expect(savedFailures()).toBe('{}'))

  // A check doesn't end what a failed move or start left, nor does a record read again.
  save(0, { kind: 'parked', reason: 'attempts-exhausted' })
  save(2)
  await noteWslMovesRead(new Set(['Ubuntu']))
  await noteWslMovesRead(new Set())
  save(0, record.state, { passed: 'check' })
  await lastLaunchSaved()
  expect(await wslBridgeHoldReasons()).toEqual(['attempts_exhausted', 'keeps_failing'])
})

it("ignores a user's check that fails after a newer one passed", async () => {
  projects = [REPO]
  wsl.running = ['Ubuntu']
  await launch()
  const { promise, reject } = Promise.withResolvers<WslMoveRefusal>()
  const older = notingUserMove('Ubuntu', false, () => promise)
  notingLeftBehind('Ubuntu', ready('Ubuntu'))
  await lastLaunchSaved()
  reject(new Error('connection lost'))
  await expect(older).rejects.toThrow('connection lost')
  expect(await wslBridgeHoldReasons()).toEqual([])
})

// Its terminals may already sleep on this computer, whatever a check said meanwhile.
it.each<[string, boolean, boolean, string[]]>([
  ['after a check passed', true, true, ['user_move_failed']],
  ['after the user removed the host while it ran', true, false, ['user_move_failed']],
  ['once the user withdrew it before it went on', false, false, []]
])("a user's move that fails %s", async (_name, goesOn, wanted, reasons) => {
  projects = [REPO]
  wsl.running = ['Ubuntu']
  await launch()
  let isWanted = true
  const start = notingUsersStart(async (_distro, stillWanted) => {
    if (goesOn) {
      await stillWanted()
    }
    notingLeftBehind('Ubuntu', ready('Ubuntu'))
    isWanted = wanted
    throw new Error('wsl_move_window_unavailable')
  })
  await expect(start('Ubuntu', async () => isWanted, {}, 'user')).rejects.toThrow()
  expect(await wslBridgeHoldReasons()).toEqual(reasons)
})

// No move takes such a project, and its drive path can't be opened: offline it would be lost.
it('stays online for a drive project refused for good, until it is converted or removed', async () => {
  const drive = '\\\\wsl.localhost\\Ubuntu\\mnt\\c\\app'
  projects = [drive]
  await launch()
  const answer = (result: WslDriveUncConversionResult) =>
    noteDriveConversionResult({ distro: 'Ubuntu', repoIds: ['r'] }, result, {
      getRepos: () => [
        { id: 'r', path: drive, displayName: 'app', badgeColor: '#000', addedAt: 0 }
      ],
      getFolderWorkspaces: () => []
    })
  const refuse = (...blockers: WslDriveUncConversionBlocker[]) =>
    answer({ outcome: 'refused', blockers })
  const outside = {
    kind: 'wsl-authored-worktrees',
    repoId: 'r',
    paths: ['/home/u/wt'],
    records: [{ path: '/home/u/wt', reason: 'out-of-reach' }]
  } satisfies WslDriveUncConversionBlocker
  refuse({ kind: 'windows-git-missing' })
  refuse({ kind: 'not-convertible', id: 'r', reason: 'duplicate-windows-project' })
  await noteWslMoveStopped('Debian', 'stuck')
  expect(wslBridgeOfflineState()).toBe('on')

  refuse(outside)
  await vi.waitFor(() => expect(wslBridgeOfflineState()).toBe('setup_hold'))
  expect(await wslBridgeHoldReasons()).toEqual(['drive_not_convertible'])
  // Neither a finished move nor a check that stopped earlier says it can be converted now.
  notingLeftBehind('Ubuntu', NOTHING_NEW)
  refuse({ kind: 'drive-mounts-unreadable' })
  expect(await nextLaunch()).toBe('setup_hold')

  projects = ['C:\\app', REPO]
  expect(await nextLaunch()).toBe('on')

  // Two refusals at once keep both paths.
  const other = drive.replace('app', 'other')
  await Promise.all([other, `${other}2`].map((p) => noteWslDriveConversion('Ubuntu', [p], true)))
  projects = [other]
  expect(await nextLaunch()).toBe('setup_hold')
  // One that passes at the same moment doesn't take the other's refusal along.
  await noteWslDriveConversion('Ubuntu', [drive, `${other}2`], false)
  await Promise.all([
    noteWslDriveConversion('Ubuntu', [other], false),
    noteWslDriveConversion('Ubuntu', [drive], true)
  ])
  projects = [drive]
  expect(await nextLaunch()).toBe('setup_hold')

  answer({ outcome: 'confirm-worktree-links', paths: [] })
  await vi.waitFor(() => expect(savedFailures()).toBe('{}'))
  expect(await nextLaunch()).toBe('on')
})
