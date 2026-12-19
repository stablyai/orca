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
  WINDOWS_BRIDGE_ONEHOP_DOWNLOAD_MAX_DURATION_MS,
  WINDOWS_BRIDGE_ONEHOP_DOWNLOAD_STALL_TIMEOUT_MS,
  WINDOWS_BRIDGE_ONEHOP_ENABLED,
  WINDOWS_BRIDGE_ONEHOP_ENV,
  WINDOWS_BRIDGE_ONEHOP_VERIFY_TIMEOUT_MS,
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
  vi.useRealTimers()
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
    files: [{ url: `Quibo-${version}-x64.exe`, sha512: 'abc', size: 1000 }],
    path: `Quibo-${version}-x64.exe`,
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
  progress: { detail: string; percent: number | null }[]
  closedQuietly: () => boolean
} {
  let closedQuietly = false
  const progress: { detail: string; percent: number | null }[] = []
  return {
    progress,
    closedQuietly: () => closedQuietly,
    handle: {
      show: vi.fn(),
      setProgress: (detail, percent) => progress.push({ detail, percent }),
      closeQuietly: () => {
        closedQuietly = true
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
    prepareUpdaterProxy: async () => true,
    loadAutoUpdater: () => updater,
    createUpdaterLogger: () => null,
    resolveInstallDirectory: () => 'C:\\Users\\Alice\\AppData\\Local\\Programs\\Quibo',
    createFinishingWindow: () => fakeWindow.handle,
    setStartupUpdateInstallInProgress,
    armExitWatchdog,
    disarmExitWatchdog,
    subscribeBeforeQuit: (cb) => {
      beforeQuitListeners.add(cb)
      return () => beforeQuitListeners.delete(cb)
    },
    checkTimeoutMs: 5_000,
    downloadStallTimeoutMs: 5_000,
    verifyTimeoutMs: 10_000,
    downloadMaxDurationMs: 60_000,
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
  it('honors env kill-switch and check/stall/ceiling timeout constants', () => {
    expect(WINDOWS_BRIDGE_ONEHOP_ENABLED).toBe(true)
    expect(WINDOWS_BRIDGE_ONEHOP_CHECK_TIMEOUT_MS).toBe(15_000)
    expect(WINDOWS_BRIDGE_ONEHOP_DOWNLOAD_STALL_TIMEOUT_MS).toBe(30_000)
    expect(WINDOWS_BRIDGE_ONEHOP_VERIFY_TIMEOUT_MS).toBe(2 * 60_000)
    expect(WINDOWS_BRIDGE_ONEHOP_DOWNLOAD_MAX_DURATION_MS).toBe(10 * 60_000)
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
      expect(h.updater.installDirectory).toBe('C:\\Users\\Alice\\AppData\\Local\\Programs\\Quibo')
      expect(h.updater.receivedDownloadToken).toBe(h.token)
      expect(h.updater.quitAndInstallCalls).toEqual([[false, true]])
      expect(h.fakeWindow.progress).toEqual([
        { detail: 'Downloading update, please wait...', percent: null },
        { detail: 'Downloading update, please wait...', percent: null },
        { detail: 'Downloading update, please wait...', percent: 42 },
        { detail: 'Installing… Quibo will reopen in a moment', percent: null }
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

  it('never starts a check when the updater proxy settles after bridge cancellation', async () => {
    vi.useFakeTimers()
    const proxy = Promise.withResolvers<boolean>()
    const { deps, updater } = makeRunnerHarness({ prepareUpdaterProxy: () => proxy.promise })
    const checks: string[] = []
    updater.checkForUpdatesImpl = async () => {
      checks.push('started')
      return null
    }
    const result = runWindowsBridgeOneHop(deps)
    await vi.advanceTimersByTimeAsync(5_000)
    expect(await result).toEqual({ action: 'continue', reason: 'timeout' })
    proxy.resolve(true)
    await vi.advanceTimersByTimeAsync(0)
    expect(checks).toEqual([])
  })

  it('allows steady-slow downloads past 2 min, times out on 30 s stall, and enforces 10 min ceiling and 15 s check cap', async () => {
    vi.useFakeTimers()

    // 1. Hung check fails open at 15 s check cap.
    const checkHung = makeRunnerHarness({
      checkTimeoutMs: WINDOWS_BRIDGE_ONEHOP_CHECK_TIMEOUT_MS,
      downloadStallTimeoutMs: WINDOWS_BRIDGE_ONEHOP_DOWNLOAD_STALL_TIMEOUT_MS,
      downloadMaxDurationMs: WINDOWS_BRIDGE_ONEHOP_DOWNLOAD_MAX_DURATION_MS
    })
    checkHung.updater.checkForUpdatesImpl = () => new Promise(() => {})
    const checkPromise = runWindowsBridgeOneHop(checkHung.deps)
    await vi.advanceTimersByTimeAsync(WINDOWS_BRIDGE_ONEHOP_CHECK_TIMEOUT_MS)
    expect(await checkPromise).toEqual({ action: 'continue', reason: 'timeout' })
    expect(checkHung.updater.quitAndInstallCalls).toHaveLength(0)

    // 2. Steady-slow download taking 3 min (> 2 min) with progress every 15 s completes without timing out.
    const slowSteady = makeRunnerHarness({
      checkTimeoutMs: WINDOWS_BRIDGE_ONEHOP_CHECK_TIMEOUT_MS,
      downloadStallTimeoutMs: WINDOWS_BRIDGE_ONEHOP_DOWNLOAD_STALL_TIMEOUT_MS,
      downloadMaxDurationMs: WINDOWS_BRIDGE_ONEHOP_DOWNLOAD_MAX_DURATION_MS
    })
    const slowDownload = Promise.withResolvers<string[]>()
    slowSteady.updater.downloadUpdateImpl = () => slowDownload.promise
    const slowPromise = runWindowsBridgeOneHop(slowSteady.deps)
    for (let step = 1; step <= 12; step++) {
      await vi.advanceTimersByTimeAsync(15_000)
      slowSteady.updater.emit('download-progress', {
        percent: Math.round((step / 12) * 99),
        total: 120_000_000,
        transferred: step * 10_000_000
      })
    }
    expect(slowSteady.token.cancel).not.toHaveBeenCalled()
    slowDownload.resolve(['C:\\tmp\\orca.exe'])
    expect(await slowPromise).toEqual({ action: 'installing', targetVersion: '1.4.308' })
    expect(slowSteady.updater.quitAndInstallCalls).toEqual([[false, true]])

    // 3. Stalled download (no bytes advancing for 30 s, even with duplicate unchanged progress ticks) times out.
    const stalled = makeRunnerHarness({
      checkTimeoutMs: WINDOWS_BRIDGE_ONEHOP_CHECK_TIMEOUT_MS,
      downloadStallTimeoutMs: WINDOWS_BRIDGE_ONEHOP_DOWNLOAD_STALL_TIMEOUT_MS,
      downloadMaxDurationMs: WINDOWS_BRIDGE_ONEHOP_DOWNLOAD_MAX_DURATION_MS
    })
    stalled.updater.downloadUpdateImpl = () => new Promise(() => {})
    const stalledPromise = runWindowsBridgeOneHop(stalled.deps)
    await vi.advanceTimersByTimeAsync(5_000)
    stalled.updater.emit('download-progress', {
      percent: 1,
      total: 10_000_000,
      transferred: 65_536
    })
    await vi.advanceTimersByTimeAsync(20_000)
    // Duplicate unchanged transferred count must not reset the stall timer.
    stalled.updater.emit('download-progress', {
      percent: 1,
      total: 10_000_000,
      transferred: 65_536
    })
    await vi.advanceTimersByTimeAsync(10_000)
    expect(await stalledPromise).toEqual({ action: 'continue', reason: 'timeout' })
    expect(stalled.token.cancel).toHaveBeenCalledTimes(1)
    expect(stalled.fakeWindow.closedQuietly()).toBe(true)

    // 4. Overall 10 min ceiling still applies even if bytes keep trickling every 15 s.
    const ceiling = makeRunnerHarness({
      checkTimeoutMs: WINDOWS_BRIDGE_ONEHOP_CHECK_TIMEOUT_MS,
      downloadStallTimeoutMs: WINDOWS_BRIDGE_ONEHOP_DOWNLOAD_STALL_TIMEOUT_MS,
      downloadMaxDurationMs: WINDOWS_BRIDGE_ONEHOP_DOWNLOAD_MAX_DURATION_MS
    })
    ceiling.updater.downloadUpdateImpl = () => new Promise(() => {})
    const ceilingPromise = runWindowsBridgeOneHop(ceiling.deps)
    let bytes = 0
    for (let step = 0; step < 41; step++) {
      await vi.advanceTimersByTimeAsync(15_000)
      bytes += 1_000
      ceiling.updater.emit('download-progress', {
        percent: Math.min(99, step),
        total: 100_000_000,
        transferred: bytes
      })
    }
    expect(await ceilingPromise).toEqual({ action: 'continue', reason: 'timeout' })
    expect(ceiling.token.cancel).toHaveBeenCalledTimes(1)
    expect(ceiling.fakeWindow.closedQuietly()).toBe(true)

    // 5. Differential-to-full fallback (transferred resets below prior peak) resets stall clock and completes.
    const fallback = makeRunnerHarness({
      checkTimeoutMs: WINDOWS_BRIDGE_ONEHOP_CHECK_TIMEOUT_MS,
      downloadStallTimeoutMs: WINDOWS_BRIDGE_ONEHOP_DOWNLOAD_STALL_TIMEOUT_MS,
      downloadMaxDurationMs: WINDOWS_BRIDGE_ONEHOP_DOWNLOAD_MAX_DURATION_MS
    })
    const fallbackDownload = Promise.withResolvers<string[]>()
    fallback.updater.downloadUpdateImpl = () => fallbackDownload.promise
    const fallbackPromise = runWindowsBridgeOneHop(fallback.deps)
    await vi.advanceTimersByTimeAsync(10_000)
    fallback.updater.emit('download-progress', {
      percent: 80,
      total: 60_000_000,
      transferred: 50_000_000
    })
    // Differential fails and full download restarts at low transferred bytes for > 30 s before passing 50 MB.
    for (let step = 1; step <= 4; step++) {
      await vi.advanceTimersByTimeAsync(15_000)
      fallback.updater.emit('download-progress', {
        percent: step * 5,
        total: 120_000_000,
        transferred: step * 5_000_000
      })
    }
    expect(fallback.token.cancel).not.toHaveBeenCalled()
    fallbackDownload.resolve(['C:\\tmp\\orca.exe'])
    expect(await fallbackPromise).toEqual({ action: 'installing', targetVersion: '1.4.308' })

    // 6. Replay real electron-updater bug: differential _flush() emits percent=100 / total=0, then
    //    full download stalls with no events -> must fall open at 30 s stall timeout, not 2 m or 10 m.
    const diffZeroStall = makeRunnerHarness({
      checkTimeoutMs: WINDOWS_BRIDGE_ONEHOP_CHECK_TIMEOUT_MS,
      downloadStallTimeoutMs: WINDOWS_BRIDGE_ONEHOP_DOWNLOAD_STALL_TIMEOUT_MS,
      verifyTimeoutMs: WINDOWS_BRIDGE_ONEHOP_VERIFY_TIMEOUT_MS,
      downloadMaxDurationMs: WINDOWS_BRIDGE_ONEHOP_DOWNLOAD_MAX_DURATION_MS
    })
    diffZeroStall.updater.downloadUpdateImpl = () => new Promise(() => {})
    const diffZeroPromise = runWindowsBridgeOneHop(diffZeroStall.deps)
    await vi.advanceTimersByTimeAsync(1_000)
    diffZeroStall.updater.emit('download-progress', { percent: 100, total: 0, transferred: 0 })
    await vi.advanceTimersByTimeAsync(WINDOWS_BRIDGE_ONEHOP_DOWNLOAD_STALL_TIMEOUT_MS - 1_000)
    expect(await diffZeroPromise).toEqual({ action: 'continue', reason: 'timeout' })
    expect(diffZeroStall.token.cancel).toHaveBeenCalledTimes(1)

    // 7. Differential with total > 0 hits 100% before failing checksum, then full download starts
    //    and stalls -> changed transferred re-arms the 30 s stall timer.
    const diffFullStall = makeRunnerHarness({
      checkTimeoutMs: WINDOWS_BRIDGE_ONEHOP_CHECK_TIMEOUT_MS,
      downloadStallTimeoutMs: WINDOWS_BRIDGE_ONEHOP_DOWNLOAD_STALL_TIMEOUT_MS,
      verifyTimeoutMs: WINDOWS_BRIDGE_ONEHOP_VERIFY_TIMEOUT_MS,
      downloadMaxDurationMs: WINDOWS_BRIDGE_ONEHOP_DOWNLOAD_MAX_DURATION_MS
    })
    diffFullStall.updater.downloadUpdateImpl = () => new Promise(() => {})
    const diffFullPromise = runWindowsBridgeOneHop(diffFullStall.deps)
    await vi.advanceTimersByTimeAsync(2_000)
    diffFullStall.updater.emit('download-progress', {
      percent: 100,
      total: 50_000_000,
      transferred: 50_000_000
    })
    await vi.advanceTimersByTimeAsync(2_000)
    diffFullStall.updater.emit('download-progress', {
      percent: 1,
      total: 120_000_000,
      transferred: 65_536
    })
    await vi.advanceTimersByTimeAsync(WINDOWS_BRIDGE_ONEHOP_DOWNLOAD_STALL_TIMEOUT_MS)
    expect(await diffFullPromise).toEqual({ action: 'continue', reason: 'timeout' })
    expect(diffFullStall.token.cancel).toHaveBeenCalledTimes(1)

    // 8. Genuine full completion followed by 90 s verification succeeds; hung verification falls open at 2 min limit.
    const slowVerify = makeRunnerHarness({
      checkTimeoutMs: WINDOWS_BRIDGE_ONEHOP_CHECK_TIMEOUT_MS,
      downloadStallTimeoutMs: WINDOWS_BRIDGE_ONEHOP_DOWNLOAD_STALL_TIMEOUT_MS,
      verifyTimeoutMs: WINDOWS_BRIDGE_ONEHOP_VERIFY_TIMEOUT_MS,
      downloadMaxDurationMs: WINDOWS_BRIDGE_ONEHOP_DOWNLOAD_MAX_DURATION_MS
    })
    const slowVerifyDownload = Promise.withResolvers<string[]>()
    slowVerify.updater.downloadUpdateImpl = () => slowVerifyDownload.promise
    const slowVerifyPromise = runWindowsBridgeOneHop(slowVerify.deps)
    await vi.advanceTimersByTimeAsync(5_000)
    slowVerify.updater.emit('download-progress', {
      percent: 100,
      total: 120_000_000,
      transferred: 120_000_000
    })
    await vi.advanceTimersByTimeAsync(90_000)
    expect(slowVerify.token.cancel).not.toHaveBeenCalled()
    slowVerifyDownload.resolve(['C:\\tmp\\orca.exe'])
    expect(await slowVerifyPromise).toEqual({ action: 'installing', targetVersion: '1.4.308' })

    const hungVerify = makeRunnerHarness({
      checkTimeoutMs: WINDOWS_BRIDGE_ONEHOP_CHECK_TIMEOUT_MS,
      downloadStallTimeoutMs: WINDOWS_BRIDGE_ONEHOP_DOWNLOAD_STALL_TIMEOUT_MS,
      verifyTimeoutMs: WINDOWS_BRIDGE_ONEHOP_VERIFY_TIMEOUT_MS,
      downloadMaxDurationMs: WINDOWS_BRIDGE_ONEHOP_DOWNLOAD_MAX_DURATION_MS
    })
    hungVerify.updater.downloadUpdateImpl = () => new Promise(() => {})
    const hungVerifyPromise = runWindowsBridgeOneHop(hungVerify.deps)
    await vi.advanceTimersByTimeAsync(5_000)
    hungVerify.updater.emit('download-progress', {
      percent: 100,
      total: 120_000_000,
      transferred: 120_000_000
    })
    await vi.advanceTimersByTimeAsync(WINDOWS_BRIDGE_ONEHOP_VERIFY_TIMEOUT_MS)
    expect(await hungVerifyPromise).toEqual({ action: 'continue', reason: 'timeout' })
    expect(hungVerify.token.cancel).toHaveBeenCalledTimes(1)
  })

  it('fails open on offline, signature failure, failed handoff, and unwritable state', async () => {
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
