import { execFileSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  bundleCoordinationDir,
  macCoordinationRoot,
  parkRecordPath,
  SERVE_COMMIT_DEADLINE_MS,
  type ServeParkRecord
} from '#shared/remote-runtime/serve-supervisor/serve-bundle-coordination'
import {
  MAX_COORDINATION_JSON_BYTES,
  openServeBundlePark,
  readMacBundleIdentitySync,
  resolveRealMacAppBundleSync
} from '#shared/remote-runtime/serve-supervisor/serve-bundle-park'
import { createUpdaterCollaborators } from '../updater-collaborators'
import {
  commitServeSupervisorPark,
  commitServeSupervisorParkOnQuit,
  parkServeSupervisorsForInstall,
  pendingServeSupervisorQuitCommit,
  releaseServeSupervisorPark,
  ServeSupervisorParkCommitRefusedError
} from '../lifecycle/serve-supervisor-install-park'
import {
  decideMacUpdateReopenGuard,
  exitIfMacUpdateRestartInProgress,
  MAC_UPDATE_REOPEN_GUARD_MAX_AGE_MS,
  type MacUpdateReopenGuardInput
} from './update-reopen-guard'
import { app } from 'electron'

vi.mock('electron', () => ({
  app: {
    isPackaged: true,
    getVersion: () => '1.0.0',
    exit: vi.fn()
  },
  BrowserWindow: {
    getAllWindows: () => []
  }
}))

type Fixture = {
  root: string
  homeDir: string
  macUserDataRoot: string
  bundlePath: string
  realBundlePath: string
  execPath: string
  resourcesPath: string
  shipItPath: string
  parkPath: string
  baseNow: number
  writePark: (record: Partial<ServeParkRecord> | string) => void
  writeShipIt: (payload: Record<string, unknown> | string) => void
  input: (overrides?: Partial<MacUpdateReopenGuardInput>) => MacUpdateReopenGuardInput
}

function createFixture(bundleName = 'Orca.app'): Fixture {
  const root = mkdtempSync(join(tmpdir(), 'orca-reopen-guard-'))
  const homeDir = join(root, 'home')
  const macUserDataRoot = macCoordinationRoot(homeDir)
  const bundlePath = join(root, bundleName)
  const macOsDir = join(bundlePath, 'Contents', 'MacOS')
  const resourcesPath = join(bundlePath, 'Contents', 'Resources')
  const execPath = join(macOsDir, 'Orca')
  mkdirSync(macOsDir, { recursive: true })
  mkdirSync(resourcesPath, { recursive: true })
  writeFileSync(execPath, '')
  writeFileSync(join(bundlePath, 'Contents', 'Info.plist'), '<plist>v1.0.0</plist>')

  const realBundlePath = resolveRealMacAppBundleSync(execPath)!
  const coordDir = bundleCoordinationDir(realBundlePath, macUserDataRoot)
  const parkPath = parkRecordPath(coordDir)
  const shipItPath = join(
    homeDir,
    'Library',
    'Caches',
    'com.stablyai.orca.ShipIt',
    'ShipItState.plist'
  )
  const baseNow = 1_700_000_000_000

  const writePark = (record: Partial<ServeParkRecord> | string): void => {
    mkdirSync(coordDir, { recursive: true })
    if (typeof record === 'string') {
      writeFileSync(parkPath, record)
      return
    }
    const full: ServeParkRecord = {
      schemaVersion: 1,
      attemptId: 'attempt-1',
      installerPid: process.pid,
      phase: 'commit',
      createdAt: baseNow - 5_000,
      committedAt: baseNow - 2_000,
      parkDeadlineAt: baseNow + 60_000,
      commitDeadlineAt: baseNow + SERVE_COMMIT_DEADLINE_MS,
      bundleBefore: readMacBundleIdentitySync(realBundlePath),
      supervisorPids: [],
      desktopRestart: true,
      sourceVersion: '1.0.0',
      targetVersion: '1.1.0',
      ...record
    }
    writeFileSync(parkPath, JSON.stringify(full))
  }

  const writeShipIt = (payload: Record<string, unknown> | string): void => {
    mkdirSync(join(homeDir, 'Library', 'Caches', 'com.stablyai.orca.ShipIt'), { recursive: true })
    writeFileSync(shipItPath, typeof payload === 'string' ? payload : JSON.stringify(payload))
  }

  writePark({})
  writeShipIt({
    targetBundleURL: `${pathToFileURL(realBundlePath).href}/`,
    launchAfterInstallation: true
  })

  return {
    root,
    homeDir,
    macUserDataRoot,
    bundlePath,
    realBundlePath,
    execPath,
    resourcesPath,
    shipItPath,
    parkPath,
    baseNow,
    writePark,
    writeShipIt,
    input: (overrides = {}) => ({
      platform: 'darwin',
      isPackaged: true,
      argv: [execPath],
      env: {},
      execPath,
      currentVersion: '1.0.0',
      homeDir,
      now: () => baseNow,
      ...overrides
    })
  }
}

describe('decideMacUpdateReopenGuard', () => {
  let fixture: Fixture

  beforeEach(() => {
    fixture = createFixture()
  })

  afterEach(async () => {
    vi.useRealTimers()
    vi.restoreAllMocks()
    await releaseServeSupervisorPark()
    rmSync(fixture.root, { recursive: true, force: true })
  })

  it('refuses an active desktop restart collision without mutating park.json', () => {
    const parkBefore = readFileSync(fixture.parkPath, 'utf8')
    const argv = [fixture.execPath, '-psn_0_123456']
    const argvCopy = [...argv]

    expect(decideMacUpdateReopenGuard(fixture.input({ argv }))).toBe('exit-for-update')
    expect(readFileSync(fixture.parkPath, 'utf8')).toBe(parkBefore)
    expect(argv).toEqual(argvCopy)
  })

  it('round-trips a real park + desktopRestart commit and clears restart metadata on unpark', async () => {
    rmSync(fixture.parkPath, { force: true })
    let now = fixture.baseNow
    const parked = await parkServeSupervisorsForInstall(fixture.execPath, [], {
      macUserDataRoot: fixture.macUserDataRoot,
      listBlockers: async () => [],
      now: () => now
    })
    expect(parked).toEqual({ kind: 'parked' })
    expect(decideMacUpdateReopenGuard(fixture.input({ now: () => now }))).toBe('continue')

    now += 1_000
    await commitServeSupervisorPark(
      async () => [],
      () => now,
      {
        sourceVersion: '1.0.0',
        targetVersion: '1.1.0'
      }
    )
    expect(decideMacUpdateReopenGuard(fixture.input({ now: () => now + 500 }))).toBe(
      'exit-for-update'
    )

    await releaseServeSupervisorPark()
    expect(decideMacUpdateReopenGuard(fixture.input({ now: () => now + 1_000 }))).toBe('continue')

    const onDisk: unknown = JSON.parse(readFileSync(fixture.parkPath, 'utf8'))
    expect(onDisk).toMatchObject({ phase: 'unpark' })
    expect(onDisk).not.toHaveProperty('desktopRestart')
    expect(onDisk).not.toHaveProperty('sourceVersion')
    expect(onDisk).not.toHaveProperty('targetVersion')
    expect(onDisk).not.toHaveProperty('committedAt')
  })

  it('reopens the updated app in its data folder only for the installer launch', async () => {
    rmSync(fixture.parkPath, { force: true })
    const userDataDir = join(fixture.root, 'External Drive', 'orca data')
    await parkServeSupervisorsForInstall(fixture.execPath, [], {
      macUserDataRoot: fixture.macUserDataRoot,
      listBlockers: async () => [],
      now: () => fixture.baseNow
    })
    await commitServeSupervisorPark(
      async () => [],
      () => fixture.baseNow,
      { sourceVersion: '1.0.0', targetVersion: '1.1.0', userDataDir }
    )
    const decide = (overrides: Partial<MacUpdateReopenGuardInput> = {}) =>
      decideMacUpdateReopenGuard(fixture.input({ currentVersion: '1.1.0', ...overrides }))

    // An unplugged drive opens the default profile instead of recreating the folder.
    expect(decide()).toBe('continue')
    mkdirSync(userDataDir, { recursive: true })
    expect(decide()).toEqual({ reopenUserDataDir: userDataDir, parkPath: fixture.parkPath })

    expect(decide({ now: () => fixture.baseNow + MAC_UPDATE_REOPEN_GUARD_MAX_AGE_MS + 1 })).toBe(
      'continue'
    )
    for (const arg of ['--serve', '--user-data-dir=/tmp/b', 'orca://x', '--orca-background-open']) {
      expect(decide({ argv: [fixture.execPath, arg] })).toBe('continue')
    }

    await releaseServeSupervisorPark()
    expect(decide()).toBe('continue')
    expect(readFileSync(fixture.parkPath, 'utf8')).not.toContain('userDataDir')
  })

  it('refuses automatic installs without writing park.json when a registered serve supervisor is live, while manual installs still park it', async () => {
    rmSync(fixture.parkPath, { force: true })
    let now = fixture.baseNow
    const advanceClock = async (ms: number): Promise<void> => {
      now += ms
    }
    const childPid = 999_001
    const servePark = openServeBundlePark({
      executable: fixture.execPath,
      label: 'com.stablyai.orca.serve',
      platform: 'darwin',
      userDataRoot: fixture.macUserDataRoot,
      now: () => now
    })
    expect(servePark).not.toBeNull()
    servePark!.heartbeat(childPid)
    try {
      // Automatic install with a registered Electron serve blocker holds before writing park.json.
      const refusedWithBlocker = await parkServeSupervisorsForInstall(
        fixture.execPath,
        [childPid],
        {
          macUserDataRoot: fixture.macUserDataRoot,
          listBlockers: async () => [childPid],
          allowParkSupervisors: false,
          now: () => now,
          sleep: advanceClock,
          ackWaitMs: 10
        }
      )
      expect(refusedWithBlocker).toEqual({ kind: 'refused', reason: 'busy', pids: [childPid] })
      expect(existsSync(fixture.parkPath)).toBe(false)
      expect(servePark!.pendingPark()).toBeNull()
      expect(servePark!.holds()).toBe(false)

      // Automatic install with no NSRunningApplication blockers still holds for a live registered supervisor (e.g. orcad).
      const refusedWithoutBlockers = await parkServeSupervisorsForInstall(fixture.execPath, [], {
        macUserDataRoot: fixture.macUserDataRoot,
        listBlockers: async () => [],
        allowParkSupervisors: false,
        now: () => now,
        sleep: advanceClock,
        ackWaitMs: 10
      })
      expect(refusedWithoutBlockers).toEqual({ kind: 'refused', reason: 'busy', pids: [childPid] })
      expect(existsSync(fixture.parkPath)).toBe(false)
      expect(servePark!.holds()).toBe(false)

      // Manual install still parks the live registered supervisor as before.
      let remainingBlockers = [childPid]
      const manualParked = await parkServeSupervisorsForInstall(fixture.execPath, [childPid], {
        macUserDataRoot: fixture.macUserDataRoot,
        listBlockers: async () => remainingBlockers,
        allowParkSupervisors: true,
        now: () => now,
        sleep: async (ms) => {
          now += ms
          const pending = servePark!.pendingPark()
          if (pending) {
            servePark!.ack(pending.attemptId)
            remainingBlockers = []
          }
        },
        ackWaitMs: 5_000
      })
      expect(manualParked).toEqual({ kind: 'parked' })
      expect(existsSync(fixture.parkPath)).toBe(true)
      await releaseServeSupervisorPark()
      rmSync(fixture.parkPath, { force: true })

      // Once the supervisor unregisters, automatic installs proceed cleanly.
      servePark!.unregister()
      const automaticAfterStop = await parkServeSupervisorsForInstall(fixture.execPath, [], {
        macUserDataRoot: fixture.macUserDataRoot,
        listBlockers: async () => [],
        allowParkSupervisors: false,
        now: () => now
      })
      expect(automaticAfterStop).toEqual({ kind: 'parked' })
      // While the automatic block-new-only park is active, new launches are held without stopping existing children.
      expect(servePark!.holds()).toBe(true)
      expect(servePark!.stopsRunningChild?.()).toBe(false)
      // Once committed for the native install, blockNewOnly clears so late-started helpers are stopped.
      await commitServeSupervisorPark(
        async () => [],
        () => now,
        { sourceVersion: '1.0.0', targetVersion: '1.1.0' }
      )
      const committedOnDisk: unknown = JSON.parse(readFileSync(fixture.parkPath, 'utf8'))
      expect(committedOnDisk).toMatchObject({ phase: 'commit' })
      expect(committedOnDisk).not.toHaveProperty('blockNewOnly')
      expect(servePark!.holds()).toBe(true)
      expect(servePark!.stopsRunningChild?.()).toBe(true)
      await releaseServeSupervisorPark()
      rmSync(fixture.parkPath, { force: true })

      // commitServeSupervisorPark throws typed ServeSupervisorParkCommitRefusedError on probe failure, late blockers, or expiry.
      for (const scenario of [
        {
          list: async () => {
            throw new Error('osascript timeout')
          },
          commitAt: now,
          reason: 'probe_failed',
          pids: []
        },
        {
          list: async () => [7777],
          commitAt: now,
          reason: 'running_instances',
          pids: [7777]
        },
        {
          list: async () => [],
          commitAt: now + 2 * 60_000,
          reason: 'expired',
          pids: []
        }
      ]) {
        await parkServeSupervisorsForInstall(fixture.execPath, [], {
          macUserDataRoot: fixture.macUserDataRoot,
          listBlockers: async () => [],
          allowParkSupervisors: false,
          now: () => now
        })
        const caught = await commitServeSupervisorPark(
          scenario.list,
          () => scenario.commitAt
        ).catch((error: unknown) => error)
        expect(caught).toBeInstanceOf(ServeSupervisorParkCommitRefusedError)
        expect(caught).toMatchObject({
          reason: scenario.reason,
          pids: scenario.pids
        })
        expect(servePark!.holds()).toBe(false)
        rmSync(fixture.parkPath, { force: true })
      }

      // Race: a supervisor registers between the initial registration snapshot and writing park.json.
      let nowCalls = 0
      let sawStopsRunningChildWhileParked: boolean | null = null
      const racedResult = await parkServeSupervisorsForInstall(fixture.execPath, [], {
        macUserDataRoot: fixture.macUserDataRoot,
        listBlockers: async () => {
          sawStopsRunningChildWhileParked = servePark!.stopsRunningChild?.() ?? servePark!.holds()
          return []
        },
        allowParkSupervisors: false,
        now: () => {
          nowCalls += 1
          if (nowCalls === 2) {
            servePark!.heartbeat(childPid)
          }
          return now
        }
      })
      expect(sawStopsRunningChildWhileParked).toBe(false)
      expect(racedResult).toEqual({ kind: 'refused', reason: 'busy', pids: [childPid] })
      expect(servePark!.holds()).toBe(false)
    } finally {
      servePark!.unregister()
    }
  })

  it('refreshes committedAt when deferred macOS staging finishes after 95s before quit', async () => {
    rmSync(fixture.parkPath, { force: true })
    vi.useFakeTimers()
    vi.setSystemTime(fixture.baseNow)

    const parked = await parkServeSupervisorsForInstall(fixture.execPath, [], {
      macUserDataRoot: fixture.macUserDataRoot,
      listBlockers: async () => [],
      now: () => Date.now()
    })
    expect(parked).toEqual({ kind: 'parked' })
    await commitServeSupervisorPark(
      async () => [],
      () => Date.now(),
      {
        sourceVersion: '1.0.0',
        targetVersion: '1.1.0'
      }
    )
    const beforeRefresh: unknown = JSON.parse(readFileSync(fixture.parkPath, 'utf8'))
    const originalCommitDeadlineAt = fixture.baseNow + SERVE_COMMIT_DEADLINE_MS
    expect(beforeRefresh).toMatchObject({
      committedAt: fixture.baseNow,
      commitDeadlineAt: originalCommitDeadlineAt
    })

    // Slow team-managed staging finishes at t=95s; native readiness refreshes committedAt before quit.
    const { handoff, installer, quitTimeInstall } = createUpdaterCollaborators()
    vi.spyOn(quitTimeInstall, 'isMacStagingDeferred').mockReturnValue(true)
    handoff.begin()
    handoff.markNativeInvoked()

    vi.setSystemTime(fixture.baseNow + 95_000)
    try {
      installer.commitStagedMacInstall()
      await pendingServeSupervisorQuitCommit()

      const afterRefresh: unknown = JSON.parse(readFileSync(fixture.parkPath, 'utf8'))
      expect(afterRefresh).toMatchObject({
        committedAt: fixture.baseNow + 95_000,
        commitDeadlineAt: originalCommitDeadlineAt
      })

      // Reopen at t=97s (2s after staging finished) is refused, while t=95s+90s+1ms still expires.
      expect(
        decideMacUpdateReopenGuard(fixture.input({ now: () => fixture.baseNow + 97_000 }))
      ).toBe('exit-for-update')
      expect(
        decideMacUpdateReopenGuard(
          fixture.input({
            now: () => fixture.baseNow + 95_000 + MAC_UPDATE_REOPEN_GUARD_MAX_AGE_MS + 1
          })
        )
      ).toBe('continue')
    } finally {
      await releaseServeSupervisorPark()
      handoff.reset()
    }
  })

  it.skipIf(process.platform === 'win32')(
    'matches symlinked and percent-encoded targetBundleURL paths',
    () => {
      const spaced = createFixture('Orca Beta.app')
      try {
        const linkPath = join(spaced.root, 'Orca Link.app')
        symlinkSync(spaced.bundlePath, linkPath)
        spaced.writeShipIt({
          targetBundleURL: `${pathToFileURL(linkPath).href}/`,
          launchAfterInstallation: true
        })
        expect(decideMacUpdateReopenGuard(spaced.input())).toBe('exit-for-update')
      } finally {
        rmSync(spaced.root, { recursive: true, force: true })
      }
    }
  )

  it('admits once the bundle changes, including downgrades', () => {
    // Version changed to a lower build (downgrade 1.1.0 -> 1.0.0)
    fixture.writePark({ sourceVersion: '1.1.0', targetVersion: '1.0.0' })
    expect(decideMacUpdateReopenGuard(fixture.input({ currentVersion: '1.0.0' }))).toBe('continue')

    // Info.plist swapped on disk even if currentVersion still matched sourceVersion
    fixture.writePark({ sourceVersion: '1.1.0', targetVersion: '1.0.0' })
    const plistPath = join(fixture.realBundlePath, 'Contents', 'Info.plist')
    writeFileSync(plistPath, '<plist>v1.0.0-swapped</plist>')
    utimesSync(plistPath, new Date(2_000_000_000_000), new Date(2_000_000_000_000))
    expect(decideMacUpdateReopenGuard(fixture.input({ currentVersion: '1.1.0' }))).toBe('continue')
  })

  it('admits ordinary install-on-quit and non-desktopRestart commits without stamping committedAt', async () => {
    rmSync(fixture.parkPath, { force: true })
    const parked = await parkServeSupervisorsForInstall(fixture.execPath, [], {
      macUserDataRoot: fixture.macUserDataRoot,
      listBlockers: async () => [],
      now: () => fixture.baseNow
    })
    expect(parked).toEqual({ kind: 'parked' })
    await commitServeSupervisorPark(
      async () => [],
      () => fixture.baseNow + 500
    )
    const nonDesktopOnDisk: unknown = JSON.parse(readFileSync(fixture.parkPath, 'utf8'))
    expect(nonDesktopOnDisk).not.toHaveProperty('committedAt')
    expect(nonDesktopOnDisk).not.toHaveProperty('desktopRestart')
    expect(decideMacUpdateReopenGuard(fixture.input())).toBe('continue')
    await releaseServeSupervisorPark()

    rmSync(fixture.parkPath, { force: true })
    await commitServeSupervisorParkOnQuit(
      fixture.execPath,
      fixture.macUserDataRoot,
      () => fixture.baseNow
    )
    expect(decideMacUpdateReopenGuard(fixture.input())).toBe('continue')

    fixture.writePark({ desktopRestart: undefined })
    expect(decideMacUpdateReopenGuard(fixture.input())).toBe('continue')

    writeFileSync(
      fixture.parkPath,
      JSON.stringify({
        ...JSON.parse(readFileSync(fixture.parkPath, 'utf8')),
        desktopRestart: false
      })
    )
    expect(decideMacUpdateReopenGuard(fixture.input())).toBe('continue')
  })

  it('admits on expired, missing/malformed committedAt, whitespace versions, clock-rollback, unparked, malformed, or missing park.json', () => {
    // Expired past 90s cap
    expect(
      decideMacUpdateReopenGuard(
        fixture.input({ now: () => fixture.baseNow + MAC_UPDATE_REOPEN_GUARD_MAX_AGE_MS })
      )
    ).toBe('continue')

    // Missing committedAt with fresh createdAt must never fall back to createdAt
    fixture.writePark({ createdAt: fixture.baseNow - 5_000, committedAt: undefined })
    expect(decideMacUpdateReopenGuard(fixture.input())).toBe('continue')

    // Malformed committedAt with fresh createdAt must fail open
    const malformedCommit = {
      ...JSON.parse(readFileSync(fixture.parkPath, 'utf8')),
      createdAt: fixture.baseNow - 5_000,
      committedAt: 'bad'
    }
    writeFileSync(fixture.parkPath, JSON.stringify(malformedCommit))
    expect(decideMacUpdateReopenGuard(fixture.input())).toBe('continue')

    // Whitespace-only targetVersion or sourceVersion must fail open
    fixture.writePark({ sourceVersion: '1.0.0', targetVersion: '   ' })
    expect(decideMacUpdateReopenGuard(fixture.input())).toBe('continue')
    fixture.writePark({ sourceVersion: '   ', targetVersion: '1.1.0' })
    expect(decideMacUpdateReopenGuard(fixture.input({ currentVersion: '   ' }))).toBe('continue')

    // Clock rollback: createdAt > now
    fixture.writePark({
      createdAt: fixture.baseNow + 5_000,
      committedAt: fixture.baseNow + 5_000
    })
    expect(decideMacUpdateReopenGuard(fixture.input())).toBe('continue')

    // Clock rollback: committedAt > now
    fixture.writePark({ createdAt: fixture.baseNow - 5_000, committedAt: fixture.baseNow + 1_000 })
    expect(decideMacUpdateReopenGuard(fixture.input())).toBe('continue')

    // Unparked
    fixture.writePark({ phase: 'unpark' })
    expect(decideMacUpdateReopenGuard(fixture.input())).toBe('continue')

    // Malformed JSON
    fixture.writePark('{not-json')
    expect(decideMacUpdateReopenGuard(fixture.input())).toBe('continue')

    // Missing park.json
    rmSync(fixture.parkPath, { force: true })
    expect(decideMacUpdateReopenGuard(fixture.input())).toBe('continue')
  })

  it.skipIf(process.platform === 'win32')(
    'fails open immediately without blocking on a FIFO at park.json or ShipItState.plist',
    () => {
      // FIFO at park.json (and symlink to FIFO)
      rmSync(fixture.parkPath, { force: true })
      const realFifo = join(fixture.root, 'park.fifo')
      execFileSync('mkfifo', [realFifo])
      symlinkSync(realFifo, fixture.parkPath)
      expect(decideMacUpdateReopenGuard(fixture.input())).toBe('continue')

      rmSync(fixture.parkPath, { force: true })
      execFileSync('mkfifo', [fixture.parkPath])
      expect(decideMacUpdateReopenGuard(fixture.input())).toBe('continue')

      // Small valid park.json paired with a FIFO at ShipItState.plist
      rmSync(fixture.parkPath, { force: true })
      fixture.writePark({})
      rmSync(fixture.shipItPath, { force: true })
      execFileSync('mkfifo', [fixture.shipItPath])
      expect(decideMacUpdateReopenGuard(fixture.input())).toBe('continue')
    }
  )

  it('fails open without parsing oversized valid JSON at park.json or ShipItState.plist', () => {
    const oversizedBytes = MAX_COORDINATION_JSON_BYTES * 2
    const pad = ' '.repeat(oversizedBytes)

    // Oversized valid park.json -> 0 JSON.parse calls
    const validParkJson = readFileSync(fixture.parkPath, 'utf8')
    fixture.writePark(`${validParkJson}${pad}`)
    const parseSpy = vi.spyOn(JSON, 'parse')
    expect(decideMacUpdateReopenGuard(fixture.input())).toBe('continue')
    expect(parseSpy).toHaveBeenCalledTimes(0)

    // Small valid park.json + oversized valid ShipItState.plist -> only park.json parsed
    parseSpy.mockClear()
    fixture.writePark({})
    const validShipItJson = readFileSync(fixture.shipItPath, 'utf8')
    fixture.writeShipIt(`${validShipItJson}${pad}`)
    expect(decideMacUpdateReopenGuard(fixture.input())).toBe('continue')
    expect(parseSpy).toHaveBeenCalledTimes(1)
  })

  it('admits when ShipItState.plist is missing, mismatched, malformed, or not relaunching', () => {
    // launchAfterInstallation: false
    fixture.writeShipIt({
      targetBundleURL: `${pathToFileURL(fixture.realBundlePath).href}/`,
      launchAfterInstallation: false
    })
    expect(decideMacUpdateReopenGuard(fixture.input())).toBe('continue')

    // Mismatched targetBundleURL (different .app bundle)
    const otherBundle = join(fixture.root, 'Other.app')
    mkdirSync(otherBundle, { recursive: true })
    fixture.writeShipIt({
      targetBundleURL: `${pathToFileURL(otherBundle).href}/`,
      launchAfterInstallation: true
    })
    expect(decideMacUpdateReopenGuard(fixture.input())).toBe('continue')

    // Non-file URL
    fixture.writeShipIt({
      targetBundleURL: 'https://example.com/Orca.app',
      launchAfterInstallation: true
    })
    expect(decideMacUpdateReopenGuard(fixture.input())).toBe('continue')

    // Malformed JSON
    fixture.writeShipIt('not-json')
    expect(decideMacUpdateReopenGuard(fixture.input())).toBe('continue')

    // Missing file
    rmSync(fixture.shipItPath, { force: true })
    expect(decideMacUpdateReopenGuard(fixture.input())).toBe('continue')
  })

  it('short-circuits and admits on non-darwin, unpackaged, E2E, serve, sidecar, CLI, recovery, and explicit file/URL/profile argv', () => {
    expect(decideMacUpdateReopenGuard(fixture.input({ platform: 'win32' }))).toBe('continue')
    expect(decideMacUpdateReopenGuard(fixture.input({ platform: 'linux' }))).toBe('continue')
    expect(decideMacUpdateReopenGuard(fixture.input({ isPackaged: false }))).toBe('continue')
    expect(
      decideMacUpdateReopenGuard(fixture.input({ env: { ORCA_E2E_USER_DATA_DIR: '/tmp/e2e' } }))
    ).toBe('continue')
    expect(decideMacUpdateReopenGuard(fixture.input({ env: { ORCA_ORCAD_SIDECAR: '1' } }))).toBe(
      'continue'
    )
    expect(
      decideMacUpdateReopenGuard(fixture.input({ env: { ORCA_BROWSER_SIDECAR_OWNER: '1' } }))
    ).toBe('continue')
    expect(decideMacUpdateReopenGuard(fixture.input({ argv: [fixture.execPath, '--serve'] }))).toBe(
      'continue'
    )
    expect(decideMacUpdateReopenGuard(fixture.input({ argv: [fixture.execPath, 'serve'] }))).toBe(
      'continue'
    )
    expect(
      decideMacUpdateReopenGuard(
        fixture.input({
          argv: [
            fixture.execPath,
            join(fixture.resourcesPath, 'app.asar.unpacked', 'out', 'cli', 'index.js'),
            'status'
          ]
        })
      )
    ).toBe('continue')
    expect(decideMacUpdateReopenGuard(fixture.input({ argv: [fixture.execPath, '--help'] }))).toBe(
      'continue'
    )
    expect(
      decideMacUpdateReopenGuard(
        fixture.input({ argv: [fixture.execPath, '--profile-state-recovery', '{}'] })
      )
    ).toBe('continue')
    expect(
      decideMacUpdateReopenGuard(
        fixture.input({ argv: [fixture.execPath, '/Users/alice/notes.md'] })
      )
    ).toBe('continue')
    expect(
      decideMacUpdateReopenGuard(
        fixture.input({ argv: [fixture.execPath, 'orca://skills/share/abc123'] })
      )
    ).toBe('continue')
    expect(
      decideMacUpdateReopenGuard(
        fixture.input({ argv: [fixture.execPath, '--user-data-dir=/tmp/other-profile'] })
      )
    ).toBe('continue')
  })

  it('exits cleanly with code 0 only when the pre-ready macOS sentinel detects a collision', () => {
    const exitSpy = vi.mocked(app.exit)
    exitSpy.mockClear()
    const origPlatform = process.platform
    const origExecPath = process.execPath
    const origArgv = process.argv
    const origHome = process.env.HOME
    const origUserProfile = process.env.USERPROFILE
    try {
      Object.defineProperty(process, 'platform', { value: 'linux', configurable: true })
      expect(exitIfMacUpdateRestartInProgress()).toBe(false)
      expect(exitSpy).not.toHaveBeenCalled()

      Object.defineProperty(process, 'platform', { value: 'darwin', configurable: true })
      Object.defineProperty(process, 'execPath', { value: fixture.execPath, configurable: true })
      process.argv = [fixture.execPath]
      process.env.HOME = fixture.homeDir
      process.env.USERPROFILE = fixture.homeDir
      vi.useFakeTimers()
      vi.setSystemTime(fixture.baseNow)

      expect(exitIfMacUpdateRestartInProgress()).toBe(true)
      expect(exitSpy).toHaveBeenCalledTimes(1)
      expect(exitSpy).toHaveBeenCalledWith(0)
    } finally {
      vi.useRealTimers()
      Object.defineProperty(process, 'platform', { value: origPlatform, configurable: true })
      Object.defineProperty(process, 'execPath', { value: origExecPath, configurable: true })
      process.argv = origArgv
      if (origHome === undefined) {
        delete process.env.HOME
      } else {
        process.env.HOME = origHome
      }
      if (origUserProfile === undefined) {
        delete process.env.USERPROFILE
      } else {
        process.env.USERPROFILE = origUserProfile
      }
    }
  })
})
