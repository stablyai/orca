import {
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
  readMacBundleIdentitySync,
  resolveRealMacAppBundleSync
} from '#shared/remote-runtime/serve-supervisor/serve-bundle-park'
import {
  commitServeSupervisorPark,
  commitServeSupervisorParkOnQuit,
  parkServeSupervisorsForInstall,
  releaseServeSupervisorPark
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
      resourcesPath,
      currentVersion: '1.0.0',
      homeDir,
      macUserDataRoot,
      shipItRequestFilePath: shipItPath,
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

  it('round-trips a real park + desktopRestart commit and admits after unpark', async () => {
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
  })

  it('matches symlinked and percent-encoded targetBundleURL paths', () => {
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
  })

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

  it('admits ordinary install-on-quit and non-desktopRestart commits', async () => {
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

  it('admits on expired, clock-rollback, unparked, malformed, or missing park.json', () => {
    // Expired past 90s cap
    expect(
      decideMacUpdateReopenGuard(
        fixture.input({ now: () => fixture.baseNow + MAC_UPDATE_REOPEN_GUARD_MAX_AGE_MS })
      )
    ).toBe('continue')

    // Clock rollback: createdAt > now
    fixture.writePark({ createdAt: fixture.baseNow + 5_000, committedAt: undefined })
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
    try {
      Object.defineProperty(process, 'platform', { value: 'linux', configurable: true })
      expect(exitIfMacUpdateRestartInProgress()).toBe(false)
      expect(exitSpy).not.toHaveBeenCalled()

      Object.defineProperty(process, 'platform', { value: 'darwin', configurable: true })
      Object.defineProperty(process, 'execPath', { value: fixture.execPath, configurable: true })
      process.argv = [fixture.execPath]
      process.env.HOME = fixture.homeDir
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
    }
  })
})
