import { EventEmitter } from 'node:events'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { UpdateInfo } from 'electron-updater'
import {
  isWindowsBridgeOneHopEnabled,
  WINDOWS_BRIDGE_ONEHOP_ENV,
  WINDOWS_SIGNING_BRIDGE_FLOOR,
  WINDOWS_UPDATE_ORIGIN_FILENAME
} from './config'
import type { FinishingUpdateWindowHandle } from './finishing-window'
import {
  runWindowsBridgeOneHop,
  type OneHopAutoUpdater,
  type OneHopCancellationToken,
  type OneHopCheckResult,
  type OneHopRunnerDeps
} from './runner'
import {
  evaluateOneHopEligibility,
  readOneHopState,
  readWindowsUpdateOrigin,
  writeOneHopState,
  type OneHopEligibilityInput,
  type WindowsBridgeOneHopState
} from './trigger'

const tempDirs: string[] = []

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'orca-win-onehop-test-'))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  vi.useRealTimers()
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) {
      rmSync(dir, { recursive: true, force: true })
    }
  }
})

function makeEligibleInput(
  overrides: Partial<OneHopEligibilityInput> = {}
): OneHopEligibilityInput {
  return {
    enabled: true,
    platform: 'win32',
    isPackaged: true,
    isServeMode: false,
    isOrcadSidecar: false,
    currentVersion: '1.4.310',
    originVersion: '1.4.306',
    automaticUpdateMode: 'notify',
    persistedState: null,
    ...overrides
  }
}

class FakeAutoUpdater extends EventEmitter implements OneHopAutoUpdater {
  autoDownload = true
  allowDowngrade = true
  disableDifferentialDownload = true
  autoInstallOnAppQuit = true
  autoRunAppAfterInstall = false
  allowPrerelease = false
  logger: unknown = null
  installDirectory?: string
  feedOptions: ReturnType<OneHopAutoUpdater['setFeedURL']> extends void
    ? Parameters<OneHopAutoUpdater['setFeedURL']>[0] | null
    : never = null
  quitAndInstallCalls: { isSilent?: boolean; isForceRunAfter?: boolean }[] = []

  checkImpl: () => Promise<OneHopCheckResult | null> = async () => {
    const updateInfo: UpdateInfo = {
      version: '1.4.311',
      files: [],
      path: 'orca-windows-setup.exe',
      sha512: 'abc',
      releaseDate: '2026-12-12T00:00:00.000Z'
    }
    return {
      isUpdateAvailable: true,
      updateInfo,
      cancellationToken: this.lastCancellationToken
    }
  }

  downloadImpl: (token?: OneHopCancellationToken) => Promise<string[]> = async () => {
    this.emit('download-progress', { percent: 45 })
    this.emit('download-progress', { percent: 100 })
    return ['C:\\temp\\orca-windows-setup.exe']
  }

  quitAndInstallImpl: (isSilent?: boolean, isForceRunAfter?: boolean) => void = () => {}

  lastCancellationToken: OneHopCancellationToken = {
    cancelled: false,
    cancel() {
      this.cancelled = true
    }
  }

  setInstallDirectory(installDirectory: string): void {
    this.installDirectory = installDirectory
  }

  setFeedURL(options: Parameters<OneHopAutoUpdater['setFeedURL']>[0]): void {
    this.feedOptions = options
  }

  checkForUpdates(): Promise<OneHopCheckResult | null> {
    return this.checkImpl()
  }

  downloadUpdate(token?: OneHopCancellationToken): Promise<string[]> {
    return this.downloadImpl(token)
  }

  quitAndInstall(isSilent?: boolean, isForceRunAfter?: boolean): void {
    this.quitAndInstallCalls.push({ isSilent, isForceRunAfter })
    this.quitAndInstallImpl(isSilent, isForceRunAfter)
  }

  subscribeDownloadProgress(listener: (percent: number) => void): () => void {
    const handler = (progress: { percent: number }): void => listener(progress.percent)
    this.on('download-progress', handler)
    return () => this.off('download-progress', handler)
  }

  subscribeError(listener: (error: unknown) => void): () => void {
    this.on('error', listener)
    return () => this.off('error', listener)
  }
}

type FakeWindowState = {
  handle: FinishingUpdateWindowHandle
  shown: boolean
  closedQuietly: boolean
  progressCalls: { detail: string; percent: number | null }[]
  triggerUserClose: () => void
}

function makeFakeWindow(): FakeWindowState {
  let listener: (() => void) | null = null
  const state: FakeWindowState = {
    shown: false,
    closedQuietly: false,
    progressCalls: [],
    triggerUserClose: () => {
      const fn = listener
      listener = null
      fn?.()
    },
    handle: {
      show: () => {
        state.shown = true
      },
      setProgress: (detail, percent) => {
        state.progressCalls.push({ detail, percent })
      },
      onUserClosed: (cb) => {
        listener = cb
      },
      clearUserClosedListener: () => {
        listener = null
      },
      closeQuietly: () => {
        state.closedQuietly = true
        listener = null
      }
    }
  }
  return state
}

function makeRunnerHarness(overrides: Partial<OneHopRunnerDeps> = {}) {
  let persistedState: WindowsBridgeOneHopState | null = null
  const savedStates: WindowsBridgeOneHopState[] = []
  const updater = new FakeAutoUpdater()
  const win = makeFakeWindow()
  let windowCreated = false
  let beforeQuitListener: (() => void) | null = null
  let watchdogArmed = false
  let startupInstallFlag = false

  updater.quitAndInstallImpl = () => {
    setImmediate(() => {
      beforeQuitListener?.()
    })
  }

  const deps: OneHopRunnerDeps = {
    enabled: true,
    platform: 'win32',
    arch: 'x64',
    isPackaged: true,
    isServeMode: false,
    isOrcadSidecar: false,
    currentVersion: '1.4.310',
    originVersion: '1.4.306',
    automaticUpdateMode: 'notify',
    releaseChannelOverride: null,
    updateDelayDays: 0,
    readState: () => persistedState,
    writeState: (next) => {
      persistedState = next
      savedStates.push(next)
      return true
    },
    prepareProxy: async () => {},
    resolveFeed: async () => ({
      kind: 'ready',
      feedUrl: 'https://github.com/stablyai/orca/releases/download/v1.4.311',
      targetVersion: '1.4.311',
      includePrerelease: false
    }),
    loadAutoUpdater: () => updater,
    createUpdaterLogger: () => ({}),
    resolveInstallDirectory: () => 'C:\\Users\\test\\AppData\\Local\\Programs\\Orca',
    createFinishingWindow: () => {
      windowCreated = true
      return win.handle
    },
    setStartupUpdateInstallInProgress: (active) => {
      startupInstallFlag = active
    },
    armExitWatchdog: () => {
      watchdogArmed = true
    },
    disarmExitWatchdog: () => {
      watchdogArmed = false
    },
    subscribeBeforeQuit: (listener) => {
      beforeQuitListener = listener
      return () => {
        if (beforeQuitListener === listener) {
          beforeQuitListener = null
        }
      }
    },
    validateUpdateInfo: (info, current) => (info.version > current ? null : 'not-newer'),
    checkWindowDelayMs: 50,
    timeoutMs: 2_000,
    installHandoffTimeoutMs: 100,
    ...overrides
  }

  return {
    deps,
    updater,
    win,
    savedStates,
    getPersistedState: () => persistedState,
    setPersistedState: (s: WindowsBridgeOneHopState | null) => {
      persistedState = s
    },
    wasWindowCreated: () => windowCreated,
    isWatchdogArmed: () => watchdogArmed,
    isStartupInstallActive: () => startupInstallFlag
  }
}

describe('Windows bridge one-hop config & eligibility', () => {
  it('supports runtime env opt-out and dark opt-in overrides', () => {
    expect(isWindowsBridgeOneHopEnabled({}, true)).toBe(true)
    expect(isWindowsBridgeOneHopEnabled({}, false)).toBe(false)
    expect(isWindowsBridgeOneHopEnabled({ [WINDOWS_BRIDGE_ONEHOP_ENV]: '0' }, true)).toBe(false)
    expect(isWindowsBridgeOneHopEnabled({ [WINDOWS_BRIDGE_ONEHOP_ENV]: 'false' }, true)).toBe(false)
    expect(isWindowsBridgeOneHopEnabled({ [WINDOWS_BRIDGE_ONEHOP_ENV]: '1' }, false)).toBe(true)
    expect(isWindowsBridgeOneHopEnabled({ [WINDOWS_BRIDGE_ONEHOP_ENV]: 'true' }, false)).toBe(true)
  })

  it('admits packaged Windows bridge upgrades from pre-bridge versions (including +e2etest)', () => {
    expect(evaluateOneHopEligibility(makeEligibleInput())).toEqual({
      eligible: true,
      fromVersion: '1.4.306',
      priorAttempts: 0
    })
    expect(
      evaluateOneHopEligibility(
        makeEligibleInput({ currentVersion: '1.4.902+e2etest', originVersion: '1.4.305' })
      )
    ).toEqual({
      eligible: true,
      fromVersion: '1.4.305',
      priorAttempts: 0
    })
    expect(
      evaluateOneHopEligibility(
        makeEligibleInput({
          currentVersion: WINDOWS_SIGNING_BRIDGE_FLOOR,
          originVersion: '1.4.307-rc.0'
        })
      )
    ).toEqual({
      eligible: true,
      fromVersion: '1.4.307-rc.0',
      priorAttempts: 0
    })
  })

  it.each([
    ['disabled flag', { enabled: false }, 'disabled'],
    ['macOS', { platform: 'darwin' as const }, 'non-windows'],
    ['Linux', { platform: 'linux' as const }, 'non-windows'],
    ['unpackaged dev build', { isPackaged: false }, 'unpackaged'],
    ['serve mode', { isServeMode: true }, 'non-desktop'],
    ['orcad sidecar', { isOrcadSidecar: true }, 'non-desktop'],
    ['hourly channel', { currentVersion: '1.4.310-hourly.202612121000' }, 'dev-channel-build'],
    ['adhoc channel', { currentVersion: '1.4.310-adhoc.20261212100000' }, 'dev-channel-build'],
    ['perf prerelease', { currentVersion: '1.4.310-rc.1.perf' }, 'dev-channel-build'],
    ['fresh install (no origin)', { originVersion: null }, 'no-origin'],
    ['invalid origin', { originVersion: 'not-a-version' }, 'no-origin'],
    ['normal update from bridge floor', { originVersion: '1.4.307' }, 'origin-at-or-above-floor'],
    ['normal update from post-bridge', { originVersion: '1.4.309' }, 'origin-at-or-above-floor'],
    [
      'team disableUpdates',
      { teamPolicy: { orgIds: ['org-1'], disableUpdates: true } },
      'team-updates-disabled'
    ],
    ['user automaticUpdateMode off', { automaticUpdateMode: 'off' as const }, 'updates-disabled'],
    [
      'loop guard exhausted',
      {
        persistedState: {
          version: 1 as const,
          bridgeVersion: '1.4.310',
          fromVersion: '1.4.306',
          attempts: 1,
          lastAttemptAt: 1_000,
          lastOutcome: 'install-failed' as const
        }
      },
      'loop-guard'
    ]
  ])('rejects %s (%s)', (_label, overrides, expectedReason) => {
    expect(evaluateOneHopEligibility(makeEligibleInput(overrides))).toEqual({
      eligible: false,
      reason: expectedReason
    })
  })

  it('allows updates when team policy forces or sets minimumVersion even if local mode is off', () => {
    expect(
      evaluateOneHopEligibility(
        makeEligibleInput({
          automaticUpdateMode: 'off',
          teamPolicy: { orgIds: ['org-1'], forceUpdates: true }
        })
      ).eligible
    ).toBe(true)
    expect(
      evaluateOneHopEligibility(
        makeEligibleInput({
          automaticUpdateMode: 'off',
          teamPolicy: { orgIds: ['org-1'], disableUpdates: true, minimumVersion: '1.4.311' }
        })
      ).eligible
    ).toBe(true)
  })

  it('reads origin file and round-trips persisted loop-guard state atomically on disk', async () => {
    const dir = makeTempDir()
    expect(await readWindowsUpdateOrigin(dir)).toBeNull()
    writeFileSync(join(dir, WINDOWS_UPDATE_ORIGIN_FILENAME), '1.4.306\r\n', 'utf8')
    expect(await readWindowsUpdateOrigin(dir)).toBe('1.4.306')

    writeFileSync(join(dir, WINDOWS_UPDATE_ORIGIN_FILENAME), 'garbage', 'utf8')
    expect(await readWindowsUpdateOrigin(dir)).toBeNull()

    expect(await readOneHopState(dir)).toBeNull()
    const record: WindowsBridgeOneHopState = {
      version: 1,
      bridgeVersion: '1.4.310',
      fromVersion: '1.4.306',
      attempts: 1,
      lastAttemptAt: 123456,
      lastOutcome: 'download-failed'
    }
    expect(await writeOneHopState(dir, record)).toBe(true)
    expect(await readOneHopState(dir)).toEqual(record)
  })

  it('keeps NSIS hooks aligned with WINDOWS_UPDATE_ORIGIN_FILENAME', () => {
    const nsh = readFileSync(join(process.cwd(), 'config/nsis/orca-installer-hooks.nsh'), 'utf8')
    expect(nsh).toContain('!macro customInit')
    expect(nsh).toContain('"DisplayVersion"')
    expect(nsh).toContain(`$INSTDIR\\resources\\${WINDOWS_UPDATE_ORIGIN_FILENAME}`)
    expect(nsh).toContain('${if} ${isUpdated}')
  })
})

describe('runWindowsBridgeOneHop', () => {
  it.each([
    ['x64', 'stable'],
    ['arm64', 'stable-arm64']
  ] as const)(
    'downloads via %s (%s) feed, installs silently with relaunch, and commits without opening main app',
    async (arch, expectedChannel) => {
      const h = makeRunnerHarness({ arch })
      const result = await runWindowsBridgeOneHop(h.deps)

      expect(result).toEqual({ action: 'installing', targetVersion: '1.4.311' })
      expect(h.updater.feedOptions).toEqual({
        provider: 'generic',
        url: 'https://github.com/stablyai/orca/releases/download/v1.4.311',
        useMultipleRangeRequest: false,
        channel: expectedChannel
      })
      expect(h.updater.autoDownload).toBe(false)
      expect(h.updater.allowDowngrade).toBe(false)
      expect(h.updater.autoInstallOnAppQuit).toBe(false)
      expect(h.updater.autoRunAppAfterInstall).toBe(true)
      expect(h.updater.installDirectory).toBe('C:\\Users\\test\\AppData\\Local\\Programs\\Orca')
      expect(h.updater.quitAndInstallCalls).toEqual([{ isSilent: true, isForceRunAfter: true }])
      expect(h.wasWindowCreated()).toBe(true)
      expect(h.win.shown).toBe(true)
      expect(h.win.progressCalls).toEqual([
        { detail: 'Downloading update…', percent: 0 },
        { detail: 'Downloading update…', percent: 45 },
        { detail: 'Downloading update…', percent: 100 },
        { detail: 'Installing update…', percent: null }
      ])
      expect(h.isWatchdogArmed()).toBe(true)
      expect(h.isStartupInstallActive()).toBe(true)
      expect(h.getPersistedState()?.attempts).toBe(1)
      expect(h.getPersistedState()?.lastOutcome).toBe('installing')
      expect(h.updater.listenerCount('error')).toBe(0)
      expect(h.updater.listenerCount('download-progress')).toBe(0)
    }
  )

  it('fails open immediately before network if loop-guard state cannot be written', async () => {
    const resolveFeed = vi.fn()
    const h = makeRunnerHarness({
      writeState: () => false,
      resolveFeed
    })

    const result = await runWindowsBridgeOneHop(h.deps)
    expect(result).toEqual({ action: 'continue', reason: 'state-write-failed' })
    expect(resolveFeed).not.toHaveBeenCalled()
    expect(h.wasWindowCreated()).toBe(false)
  })

  it('fails open without flashing the finishing window when no newer release is offered', async () => {
    const h = makeRunnerHarness({
      resolveFeed: async () => ({ kind: 'no-update' })
    })

    const result = await runWindowsBridgeOneHop(h.deps)
    expect(result).toEqual({ action: 'continue', reason: 'no-update' })
    expect(h.wasWindowCreated()).toBe(false)
    expect(h.getPersistedState()?.lastOutcome).toBe('no-update')
  })

  it('fails open when offline or feed is unavailable', async () => {
    const h = makeRunnerHarness({
      resolveFeed: async () => ({ kind: 'unavailable', detail: 'feed' })
    })

    const result = await runWindowsBridgeOneHop(h.deps)
    expect(result).toEqual({ action: 'continue', reason: 'offline-or-unavailable' })
    expect(h.getPersistedState()?.lastOutcome).toBe('offline-or-unavailable')
  })

  it('fails open when signature/publisher verification rejects the downloaded installer', async () => {
    const h = makeRunnerHarness()
    h.updater.downloadImpl = async () => {
      const err = new Error('New version 1.4.311 is not signed by the application owner')
      h.updater.emit('error', err)
      throw err
    }

    const result = await runWindowsBridgeOneHop(h.deps)
    expect(result).toEqual({ action: 'continue', reason: 'download-failed' })
    expect(h.updater.quitAndInstallCalls).toEqual([])
    expect(h.win.closedQuietly).toBe(true)
    expect(h.updater.listenerCount('error')).toBe(0)
    expect(h.getPersistedState()?.lastOutcome).toBe('download-failed')
  })

  it('cancels download and fails open when the user closes the finishing window midway', async () => {
    const h = makeRunnerHarness()
    h.updater.downloadImpl = (token) =>
      new Promise<string[]>((_resolve, reject) => {
        setTimeout(() => {
          h.win.triggerUserClose()
          if (token?.cancelled) {
            reject(new Error('Cancelled'))
          }
        }, 10)
      })

    const result = await runWindowsBridgeOneHop(h.deps)
    expect(result).toEqual({ action: 'continue', reason: 'user-closed' })
    expect(h.updater.lastCancellationToken.cancelled).toBe(true)
    expect(h.updater.quitAndInstallCalls).toEqual([])
    expect(h.updater.listenerCount('error')).toBe(0)
    expect(h.getPersistedState()?.lastOutcome).toBe('user-closed')
  })

  it('cancels download and fails open when the download exceeds the timeout budget', async () => {
    const h = makeRunnerHarness({ timeoutMs: 30, checkWindowDelayMs: 10 })
    h.updater.downloadImpl = () => new Promise<string[]>(() => {})

    const result = await runWindowsBridgeOneHop(h.deps)
    expect(result).toEqual({ action: 'continue', reason: 'timeout' })
    expect(h.updater.lastCancellationToken.cancelled).toBe(true)
    expect(h.win.closedQuietly).toBe(true)
    expect(h.updater.quitAndInstallCalls).toEqual([])
    expect(h.updater.listenerCount('error')).toBe(0)
    expect(h.getPersistedState()?.lastOutcome).toBe('timeout')
  })

  it('disarms watchdog and fails open when quitAndInstall throws or fails to initiate quit', async () => {
    const h = makeRunnerHarness({ installHandoffTimeoutMs: 30 })
    h.updater.quitAndInstallImpl = () => {
      throw new Error('spawn EACCES')
    }

    const result = await runWindowsBridgeOneHop(h.deps)
    expect(result).toEqual({ action: 'continue', reason: 'install-failed' })
    expect(h.isWatchdogArmed()).toBe(false)
    expect(h.isStartupInstallActive()).toBe(false)
    expect(h.win.closedQuietly).toBe(true)
    expect(h.getPersistedState()?.lastOutcome).toBe('install-failed')

    // Also verify silent non-quit (no error thrown, no before-quit fired).
    const h2 = makeRunnerHarness({ installHandoffTimeoutMs: 25 })
    h2.updater.quitAndInstallImpl = () => {}
    const result2 = await runWindowsBridgeOneHop(h2.deps)
    expect(result2).toEqual({ action: 'continue', reason: 'install-failed' })
    expect(h2.isWatchdogArmed()).toBe(false)
    expect(h2.isStartupInstallActive()).toBe(false)
  })

  it('enforces the loop guard on the next launch after a failed install attempt', async () => {
    const h = makeRunnerHarness()
    h.updater.quitAndInstallImpl = () => {
      throw new Error('installer failed')
    }

    const first = await runWindowsBridgeOneHop(h.deps)
    expect(first).toEqual({ action: 'continue', reason: 'install-failed' })
    expect(h.getPersistedState()?.attempts).toBe(1)

    // Second launch on the same bridge version with a valid update must skip immediately.
    const resolveFeed = vi.fn()
    const second = await runWindowsBridgeOneHop({
      ...h.deps,
      resolveFeed
    })
    expect(second).toEqual({ action: 'continue', reason: 'loop-guard' })
    expect(resolveFeed).not.toHaveBeenCalled()
  })

  it('catches unexpected exceptions in prepareProxy and fails open cleanly', async () => {
    const h = makeRunnerHarness({
      prepareProxy: async () => {
        throw new Error('unexpected proxy boom')
      }
    })

    const result = await runWindowsBridgeOneHop(h.deps)
    expect(result).toEqual({ action: 'continue', reason: 'error' })
    expect(h.isWatchdogArmed()).toBe(false)
    expect(h.isStartupInstallActive()).toBe(false)
    expect(h.getPersistedState()?.lastOutcome).toBe('error')
  })
})
