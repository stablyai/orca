import { EventEmitter } from 'node:events'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import type { UpdateInfo } from 'electron-updater'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  isWindowsBridgeOneHopEnabled,
  readPreBridgeUpdateOrigin,
  readWindowsUpdateOrigin,
  WINDOWS_BRIDGE_ONEHOP_CHECK_TIMEOUT_MS,
  WINDOWS_BRIDGE_ONEHOP_DOWNLOAD_TIMEOUT_MS,
  WINDOWS_BRIDGE_ONEHOP_ENABLED,
  WINDOWS_BRIDGE_ONEHOP_ENV,
  WINDOWS_SIGNING_BRIDGE_FLOOR,
  WINDOWS_UPDATE_ORIGIN_FILENAME
} from './config'
import type { FinishingUpdateWindowHandle } from './finishing-window'
import { runWindowsBridgeOneHop, type OneHopAutoUpdater, type OneHopRunnerDeps } from './runner'
import {
  evaluateOneHopEligibility,
  oneHopStateFilePath,
  readOneHopState,
  validateOneHopUpdateInfo,
  writeOneHopState,
  type OneHopEligibilityInput,
  type WindowsBridgeOneHopState
} from './trigger'

const tempDirs: string[] = []
async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'orca-onehop-test-'))
  tempDirs.push(dir)
  return dir
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) {
      await rm(dir, { recursive: true, force: true })
    }
  }
})

function makeEligibilityInput(
  overrides: Partial<OneHopEligibilityInput> = {}
): OneHopEligibilityInput {
  return {
    isOrcadSidecar: false,
    currentVersion: '1.4.307',
    originVersion: '1.4.306',
    automaticUpdateMode: 'notify',
    persistedState: null,
    ...overrides
  }
}

function makeUpdateInfo(version: string): UpdateInfo {
  return {
    version,
    files: [{ url: `Orca-${version}-x64.exe`, sha512: 'abc', size: 1000 }],
    path: `Orca-${version}-x64.exe`,
    sha512: 'abc',
    releaseDate: '2026-12-12T00:00:00.000Z'
  }
}

type FakeToken = { cancelled: boolean; cancel: ReturnType<typeof vi.fn<() => void>> }

class FakeAutoUpdater extends EventEmitter implements OneHopAutoUpdater<FakeToken> {
  autoDownload = true
  allowDowngrade = true
  disableDifferentialDownload = true
  autoInstallOnAppQuit = true
  autoRunAppAfterInstall = false
  allowPrerelease = false
  logger: OneHopAutoUpdater['logger'] = null
  installDirectory?: string
  feedOptions: Parameters<OneHopAutoUpdater['setFeedURL']>[0] | null = null
  quitAndInstallCalls: [boolean | undefined, boolean | undefined][] = []
  receivedDownloadToken: FakeToken | undefined = undefined

  setFeedURL(options: Parameters<OneHopAutoUpdater['setFeedURL']>[0]): void {
    this.feedOptions = options
  }
  checkForUpdatesImpl: () => ReturnType<OneHopAutoUpdater<FakeToken>['checkForUpdates']> =
    async () => null
  downloadUpdateImpl: (token?: FakeToken) => Promise<string[]> = async () => ['C:\\tmp\\orca.exe']
  quitAndInstallImpl: (isSilent?: boolean, isForceRunAfter?: boolean) => void = () => {}

  checkForUpdates(): ReturnType<OneHopAutoUpdater<FakeToken>['checkForUpdates']> {
    return this.checkForUpdatesImpl()
  }
  downloadUpdate(token?: FakeToken): Promise<string[]> {
    this.receivedDownloadToken = token
    return this.downloadUpdateImpl(token)
  }
  quitAndInstall(isSilent?: boolean, isForceRunAfter?: boolean): void {
    this.quitAndInstallCalls.push([isSilent, isForceRunAfter])
    this.quitAndInstallImpl(isSilent, isForceRunAfter)
  }
}

function makeFakeWindow(): {
  handle: FinishingUpdateWindowHandle
  triggerUserClose: () => void
  progress: { detail: string; percent: number | null }[]
  closedQuietly: () => boolean
} {
  let listener: (() => void) | null = null
  let closedQuietly = false
  const progress: { detail: string; percent: number | null }[] = []
  return {
    progress,
    closedQuietly: () => closedQuietly,
    triggerUserClose: () => listener?.(),
    handle: {
      show: vi.fn(),
      setProgress: (detail, percent) => progress.push({ detail, percent }),
      onUserClosed: (cb) => {
        listener = cb
      },
      clearUserClosedListener: () => {
        listener = null
      },
      closeQuietly: () => {
        closedQuietly = true
        listener = null
      }
    }
  }
}

function makeRunnerHarness(overrides: Partial<OneHopRunnerDeps<FakeToken>> = {}) {
  let storedState: WindowsBridgeOneHopState | null = null
  const beforeQuitListeners = new Set<() => void>()
  const fakeWindow = makeFakeWindow()
  const updater = new FakeAutoUpdater()
  const token: FakeToken = { cancelled: false, cancel: vi.fn<() => void>() }
  const setStartupUpdateInstallInProgress = vi.fn()
  const armExitWatchdog = vi.fn()
  const disarmExitWatchdog = vi.fn()

  updater.checkForUpdatesImpl = async () => ({
    isUpdateAvailable: true,
    updateInfo: makeUpdateInfo('1.4.308'),
    cancellationToken: token
  })
  updater.quitAndInstallImpl = () => {
    for (const cb of beforeQuitListeners) {
      cb()
    }
  }

  const deps: OneHopRunnerDeps<FakeToken> = {
    arch: 'x64',
    isOrcadSidecar: false,
    currentVersion: '1.4.307',
    originVersion: '1.4.306',
    automaticUpdateMode: 'notify',
    readState: () => storedState,
    writeState: (next) => {
      storedState = next
      return true
    },
    prepareProxy: async () => {},
    resolveFeed: async () => ({
      kind: 'ready',
      url: 'https://github.com/stablyai/orca/releases/download/v1.4.308',
      tags: ['v1.4.308'],
      includePrerelease: false,
      delayedUpdate: null,
      prereleaseFallback: null,
      lastGoodTag: null,
      source: 'newer'
    }),
    loadAutoUpdater: () => updater,
    createUpdaterLogger: () => null,
    resolveInstallDirectory: () => 'C:\\Users\\Alice\\AppData\\Local\\Programs\\Orca',
    createFinishingWindow: () => fakeWindow.handle,
    setStartupUpdateInstallInProgress,
    armExitWatchdog,
    disarmExitWatchdog,
    subscribeBeforeQuit: (cb) => {
      beforeQuitListeners.add(cb)
      return () => beforeQuitListeners.delete(cb)
    },
    checkTimeoutMs: 5_000,
    downloadTimeoutMs: 5_000,
    checkWindowDelayMs: 5,
    installHandoffTimeoutMs: 100,
    ...overrides
  }

  return {
    deps,
    updater,
    token,
    fakeWindow,
    setStartupUpdateInstallInProgress,
    armExitWatchdog,
    disarmExitWatchdog,
    getStoredState: () => storedState
  }
}

describe('Windows bridge one-hop config & pre-gate', () => {
  it('honors env kill-switch and split check/download timeout constants', () => {
    expect(WINDOWS_BRIDGE_ONEHOP_ENABLED).toBe(true)
    expect(WINDOWS_BRIDGE_ONEHOP_CHECK_TIMEOUT_MS).toBeLessThan(
      WINDOWS_BRIDGE_ONEHOP_DOWNLOAD_TIMEOUT_MS
    )
    expect(isWindowsBridgeOneHopEnabled({})).toBe(true)
    expect(isWindowsBridgeOneHopEnabled({ [WINDOWS_BRIDGE_ONEHOP_ENV]: '0' })).toBe(false)
    expect(isWindowsBridgeOneHopEnabled({ [WINDOWS_BRIDGE_ONEHOP_ENV]: 'false' })).toBe(false)
    expect(isWindowsBridgeOneHopEnabled({ [WINDOWS_BRIDGE_ONEHOP_ENV]: '1' }, false)).toBe(true)
  })

  it('readPreBridgeUpdateOrigin passes only valid versions below floor', async () => {
    const dir = await makeTempDir()
    expect(await readPreBridgeUpdateOrigin(dir)).toBeNull()

    await writeFile(join(dir, WINDOWS_UPDATE_ORIGIN_FILENAME), '1.4.306\r\n', 'utf8')
    expect(await readWindowsUpdateOrigin(dir)).toBe('1.4.306')
    expect(await readPreBridgeUpdateOrigin(dir)).toBe('1.4.306')

    await writeFile(join(dir, WINDOWS_UPDATE_ORIGIN_FILENAME), WINDOWS_SIGNING_BRIDGE_FLOOR, 'utf8')
    expect(await readPreBridgeUpdateOrigin(dir)).toBeNull()

    await writeFile(join(dir, WINDOWS_UPDATE_ORIGIN_FILENAME), 'not-a-version', 'utf8')
    expect(await readPreBridgeUpdateOrigin(dir)).toBeNull()

    await writeFile(join(dir, WINDOWS_UPDATE_ORIGIN_FILENAME), '1'.repeat(200), 'utf8')
    expect(await readPreBridgeUpdateOrigin(dir)).toBeNull()
  })
})

describe('evaluateOneHopEligibility', () => {
  it('triggers only on first launch after updating from < 1.4.307 and enforces policies', () => {
    expect(evaluateOneHopEligibility(makeEligibilityInput())).toEqual({
      eligible: true,
      fromVersion: '1.4.306',
      priorAttempts: 0
    })

    const cases: [Partial<OneHopEligibilityInput>, string][] = [
      [{ isOrcadSidecar: true }, 'non-desktop'],
      [{ currentVersion: '1.4.307-hourly.202612121200' }, 'dev-channel-build'],
      [{ currentVersion: '1.4.307-perf.1' }, 'dev-channel-build'],
      [{ currentVersion: '1.4.306', originVersion: '1.4.305' }, 'below-bridge-floor'],
      [{ originVersion: null }, 'no-origin'],
      [{ originVersion: '1.4.307', currentVersion: '1.4.308' }, 'origin-at-or-above-floor'],
      [
        { originVersion: '1.4.306', currentVersion: '1.4.307', automaticUpdateMode: 'off' },
        'updates-disabled'
      ],
      [{ teamPolicy: { orgIds: ['org-1'], disableUpdates: true } }, 'team-updates-disabled'],
      [{ persistedState: { bridgeVersion: '1.4.307', attempts: 1 } }, 'loop-guard']
    ]
    for (const [override, reason] of cases) {
      expect(evaluateOneHopEligibility(makeEligibilityInput(override))).toEqual({
        eligible: false,
        reason
      })
    }

    // Team forceUpdates overrides local automaticUpdateMode=off; prior attempt on another bridge version resets.
    expect(
      evaluateOneHopEligibility(
        makeEligibilityInput({
          automaticUpdateMode: 'off',
          teamPolicy: { orgIds: ['org-1'], forceUpdates: true },
          persistedState: { bridgeVersion: '1.4.307', attempts: 1 },
          currentVersion: '1.4.308'
        })
      )
    ).toEqual({ eligible: true, fromVersion: '1.4.306', priorAttempts: 0 })
  })
})

describe('one-hop persisted loop guard state', () => {
  it('round-trips atomically and ignores extra fields so strict parsing cannot disarm the guard', async () => {
    const dir = await makeTempDir()
    expect(await readOneHopState(dir)).toBeNull()

    expect(await writeOneHopState(dir, { bridgeVersion: '1.4.307', attempts: 1 })).toBe(true)
    expect(await readOneHopState(dir)).toEqual({ bridgeVersion: '1.4.307', attempts: 1 })

    // Extra legacy/diagnostic fields must not cause the guard to reset.
    await writeFile(
      oneHopStateFilePath(dir),
      JSON.stringify({ bridgeVersion: '1.4.307', attempts: 1, lastOutcome: 'future-field' }),
      'utf8'
    )
    expect(await readOneHopState(dir)).toEqual({ bridgeVersion: '1.4.307', attempts: 1 })

    await writeFile(oneHopStateFilePath(dir), '{broken', 'utf8')
    expect(await readOneHopState(dir)).toBeNull()

    const fileAsDir = join(dir, 'not-a-dir')
    await writeFile(fileAsDir, 'x', 'utf8')
    expect(await writeOneHopState(fileAsDir, { bridgeVersion: '1.4.307', attempts: 1 })).toBe(false)
  })
})

describe('validateOneHopUpdateInfo', () => {
  it('enforces newer version and team approval tags', () => {
    expect(
      validateOneHopUpdateInfo(makeUpdateInfo('1.4.308'), '1.4.307', undefined, ['v1.4.308'])
    ).toBeNull()
    expect(
      validateOneHopUpdateInfo(makeUpdateInfo('1.4.307'), '1.4.307', undefined, ['v1.4.307'])
    ).toBe('not-newer')
    expect(
      validateOneHopUpdateInfo(
        makeUpdateInfo('1.4.308'),
        '1.4.307',
        { orgIds: ['org-1'], updateChannel: 'stable' },
        ['v1.4.309']
      )
    ).toBe('team-policy-disallowed')
  })
})

describe('runWindowsBridgeOneHop', () => {
  it('completes x64 and ARM64 one-hop, configures updater directly, and blocks retrigger via loop guard', async () => {
    for (const [arch, expectedChannel] of [
      ['x64', 'stable'],
      ['arm64', 'stable-arm64']
    ] as const) {
      const h = makeRunnerHarness({ arch })
      h.updater.downloadUpdateImpl = async () => {
        h.updater.emit('download-progress', { percent: 0, total: 0 })
        h.updater.emit('download-progress', { percent: 42.4, total: 100_000 })
        return ['C:\\tmp\\orca.exe']
      }
      const result = await runWindowsBridgeOneHop(h.deps)
      expect(result).toEqual({ action: 'installing', targetVersion: '1.4.308' })
      expect(h.updater.feedOptions).toMatchObject({ provider: 'generic', channel: expectedChannel })
      expect(h.updater.installDirectory).toBe('C:\\Users\\Alice\\AppData\\Local\\Programs\\Orca')
      expect(h.updater.receivedDownloadToken).toBe(h.token)
      expect(h.updater.quitAndInstallCalls).toEqual([[false, true]])
      expect(h.fakeWindow.progress).toEqual([
        { detail: 'Downloading update, please wait...', percent: null },
        { detail: 'Downloading update, please wait...', percent: null },
        { detail: 'Downloading update, please wait...', percent: 42 },
        { detail: 'Installing… Orca will reopen in a moment', percent: null }
      ])
      expect(h.setStartupUpdateInstallInProgress).toHaveBeenCalledWith(true)
      expect(h.armExitWatchdog).toHaveBeenCalledTimes(1)
      expect(h.getStoredState()).toEqual({ bridgeVersion: '1.4.307', attempts: 1 })

      // Second launch with same bridge version hits loop guard before touching network.
      const resolveFeed = vi.fn()
      const second = await runWindowsBridgeOneHop({ ...h.deps, resolveFeed })
      expect(second).toEqual({ action: 'continue', reason: 'loop-guard' })
      expect(resolveFeed).not.toHaveBeenCalled()
    }
  })

  it('uses separate check and download timeouts and fails open cleanly on both', async () => {
    const checkHung = makeRunnerHarness({ checkTimeoutMs: 25, downloadTimeoutMs: 5_000 })
    checkHung.updater.checkForUpdatesImpl = () => new Promise(() => {})
    expect(await runWindowsBridgeOneHop(checkHung.deps)).toEqual({
      action: 'continue',
      reason: 'timeout'
    })
    expect(checkHung.updater.quitAndInstallCalls).toHaveLength(0)

    const downloadHung = makeRunnerHarness({ checkTimeoutMs: 5_000, downloadTimeoutMs: 25 })
    downloadHung.updater.downloadUpdateImpl = () => new Promise(() => {})
    expect(await runWindowsBridgeOneHop(downloadHung.deps)).toEqual({
      action: 'continue',
      reason: 'timeout'
    })
    expect(downloadHung.token.cancel).toHaveBeenCalledTimes(1)
    expect(downloadHung.fakeWindow.closedQuietly()).toBe(true)
  })

  it('fails open on offline, signature failure, user close, failed handoff, and unwritable state', async () => {
    const offline = makeRunnerHarness({
      resolveFeed: async () => {
        throw new Error('ENOTFOUND')
      }
    })
    expect(await runWindowsBridgeOneHop(offline.deps)).toEqual({
      action: 'continue',
      reason: 'offline-or-unavailable'
    })

    const badSig = makeRunnerHarness()
    badSig.updater.downloadUpdateImpl = async () => {
      throw new Error('New version is not signed by the application owner')
    }
    expect(await runWindowsBridgeOneHop(badSig.deps)).toEqual({
      action: 'continue',
      reason: 'download-failed'
    })

    const userClose = makeRunnerHarness()
    userClose.updater.downloadUpdateImpl = () =>
      new Promise(() => {
        queueMicrotask(() => userClose.fakeWindow.triggerUserClose())
      })
    expect(await runWindowsBridgeOneHop(userClose.deps)).toEqual({
      action: 'continue',
      reason: 'user-closed'
    })
    expect(userClose.token.cancel).toHaveBeenCalledTimes(1)

    const handoffFail = makeRunnerHarness({ installHandoffTimeoutMs: 25 })
    handoffFail.updater.quitAndInstallImpl = () => {}
    expect(await runWindowsBridgeOneHop(handoffFail.deps)).toEqual({
      action: 'continue',
      reason: 'install-failed'
    })
    expect(handoffFail.disarmExitWatchdog).toHaveBeenCalledTimes(1)
    expect(handoffFail.setStartupUpdateInstallInProgress).toHaveBeenLastCalledWith(false)

    const unwritable = makeRunnerHarness({ writeState: () => false })
    expect(await runWindowsBridgeOneHop(unwritable.deps)).toEqual({
      action: 'continue',
      reason: 'state-write-failed'
    })
  })
})

describe('NSIS installer hook contract', () => {
  it('deletes stale origin file unconditionally before writing on --updated installs', async () => {
    const nshPath = resolve(import.meta.dirname, '../../../../config/nsis/orca-installer-hooks.nsh')
    const nsh = await readFile(nshPath, 'utf8')
    expect(nsh).toContain('!macro customInit')
    expect(nsh).toContain('"DisplayVersion"')
    const deleteIdx = nsh.indexOf(`Delete "$INSTDIR\\resources\\${WINDOWS_UPDATE_ORIGIN_FILENAME}"`)
    const writeIdx = nsh.indexOf(
      `FileOpen $R0 "$INSTDIR\\resources\\${WINDOWS_UPDATE_ORIGIN_FILENAME}" w`
    )
    expect(deleteIdx).toBeGreaterThan(-1)
    expect(writeIdx).toBeGreaterThan(deleteIdx)
  })
})
