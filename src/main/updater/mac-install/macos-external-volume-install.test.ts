import type * as Fs from 'node:fs'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path, { join } from 'node:path'
import { app, autoUpdater, BrowserWindow, powerMonitor } from 'electron'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { UpdaterSetup } from '../lifecycle/updater-setup'
import { beginMacUpdateDownload } from './updater-mac-install'

const { devOverrides, jsUpdater, prepareThisProcessShipItStaging, windowSend } = await vi.hoisted(
  async () => {
    const { EventEmitter } = await import('node:events')
    return {
      devOverrides: new Map<string, number>(),
      jsUpdater: Object.assign(new EventEmitter(), {
        autoDownload: false,
        autoInstallOnAppQuit: false,
        autoRunAppAfterInstall: false,
        allowDowngrade: false,
        disableDifferentialDownload: false,
        allowPrerelease: false,
        setFeedURL: vi.fn(),
        checkForUpdates: vi.fn<() => Promise<unknown>>(),
        downloadUpdate: vi.fn(async () => []),
        quitAndInstall: vi.fn()
      }),
      prepareThisProcessShipItStaging: vi.fn(() => null),
      windowSend: vi.fn()
    }
  }
)

vi.mock('node:fs', async (original) => {
  const real = await original<typeof Fs>()
  const statSync: typeof real.statSync = (...args: Parameters<typeof real.statSync>) => {
    const stats = real.statSync(...args)
    if (typeof args[0] === 'string' && stats && typeof stats === 'object') {
      const override = devOverrides.get(path.resolve(args[0]))
      if (override !== undefined) {
        return Object.assign(Object.create(Object.getPrototypeOf(stats)), stats, {
          dev: override
        })
      }
    }
    return stats
  }
  return { ...real, statSync }
})

vi.mock('electron', async () => {
  const { EventEmitter } = await import('node:events')
  class MockBrowserWindow {
    isDestroyed = () => false
    webContents = {
      isDestroyed: () => false,
      send: (...args: unknown[]) => windowSend(...args)
    }
  }
  return {
    app: Object.assign(new EventEmitter(), { isPackaged: true, getVersion: () => '1.4.272' }),
    autoUpdater: new EventEmitter(),
    BrowserWindow: MockBrowserWindow,
    powerMonitor: new EventEmitter()
  }
})

vi.mock('./shipit-leftover-recovery', () => ({ prepareThisProcessShipItStaging }))
vi.mock('./macos-shipit-scheduling', () => ({ configureMacShipItScheduling: () => {} }))
vi.mock('../lifecycle/electron-updater-proxy-session')
vi.mock('../electron-updater-loader', () => ({ loadElectronAutoUpdater: () => jsUpdater }))
vi.mock('../releases/updater-prerelease-feed', () => ({
  fetchNewerReleaseTagsWithReadiness: async () => ({ state: 'ready', tags: ['v1.4.273'] })
}))
vi.mock('../releases/updater-changelog', () => ({ fetchChangelog: async () => null }))
vi.mock('../nudges/nudge-campaign', () => ({ fetchNudge: async () => null }))
vi.mock('../updater-lifecycle-diagnostics', () => ({ recordUpdaterLifecycle: vi.fn() }))

const NOW = Date.UTC(2026, 11, 1, 12)
const VERSION = '1.4.273'
const originalPlatform = process.platform
const originalExecPath = process.execPath

let root: string
let homeDir: string
let cachesDir: string

function createBundleExecPath(bundleDir: string): string {
  const macosDir = join(bundleDir, 'Contents', 'MacOS')
  mkdirSync(macosDir, { recursive: true })
  return join(macosDir, 'Orca')
}

function setProcessPlatform(platform: NodeJS.Platform): void {
  Object.defineProperty(process, 'platform', { value: platform, configurable: true })
}

function createUpdater(): UpdaterSetup {
  const updater = new UpdaterSetup()
  updater.setupAutoUpdater(new BrowserWindow(), {
    getAutomaticUpdateMode: () => 'auto',
    getLastUpdateCheckAt: () => NOW
  })
  return updater
}

beforeEach(() => {
  vi.useFakeTimers({ now: NOW })
  root = mkdtempSync(join(tmpdir(), 'orca-mac-external-vol-'))
  homeDir = join(root, 'home')
  cachesDir = join(homeDir, 'Library', 'Caches')
  mkdirSync(cachesDir, { recursive: true })
  vi.stubEnv('HOME', homeDir)
  vi.stubEnv('USERPROFILE', homeDir)
  setProcessPlatform('darwin')
  devOverrides.clear()
  windowSend.mockClear()
  prepareThisProcessShipItStaging.mockClear()
  jsUpdater.setFeedURL.mockClear()
  jsUpdater.downloadUpdate.mockClear()
  jsUpdater.quitAndInstall.mockClear()
  jsUpdater.autoInstallOnAppQuit = false
  jsUpdater.allowDowngrade = false
  jsUpdater.disableDifferentialDownload = false
  jsUpdater.allowPrerelease = false
  jsUpdater.checkForUpdates.mockReset().mockImplementation(async () => {
    jsUpdater.emit('checking-for-update')
    jsUpdater.emit('update-available', { version: VERSION })
  })
})

afterEach(() => {
  vi.clearAllTimers()
  vi.useRealTimers()
  vi.unstubAllEnvs()
  devOverrides.clear()
  setProcessPlatform(originalPlatform)
  process.execPath = originalExecPath
  autoUpdater.removeAllListeners()
  app.removeAllListeners()
  powerMonitor.removeAllListeners()
  jsUpdater.removeAllListeners()
  beginMacUpdateDownload()
  rmSync(root, { recursive: true, force: true })
})

describe('macOS external volume update guard', () => {
  it('blocks automatic download, manual download, remote checks, and install on cross-volume macOS bundles', async () => {
    const externalParent = join(root, 'external')
    const bundlePath = join(externalParent, 'Orca.app')
    process.execPath = createBundleExecPath(bundlePath)
    devOverrides.set(path.resolve(cachesDir), 100)
    devOverrides.set(path.resolve(bundlePath), 200)
    devOverrides.set(path.resolve(externalParent), 200)

    const updater = createUpdater()

    // Background check with auto-updates enabled must not auto-download or arm quit-install.
    updater.checkForUpdates()
    await vi.advanceTimersByTimeAsync(0)
    expect(updater.getUpdateStatus()).toMatchObject({ state: 'available', version: VERSION })
    expect(jsUpdater.downloadUpdate).not.toHaveBeenCalled()
    expect(prepareThisProcessShipItStaging).not.toHaveBeenCalled()
    expect(jsUpdater.autoInstallOnAppQuit).toBe(false)

    // Remote server update support reports manual-only and rejects remote check.
    expect(updater.getRemoteServerUpdateSupport()).toEqual({
      installMode: 'interactive',
      automatic: false,
      reason: 'manual-service-update-required'
    })
    expect(() => updater.checkForRemoteServerUpdate('runtime-1')).toThrow(
      'remote_update_manual_required'
    )

    // Manual download from a pinned offer clears available state, restores release source, and offers manual download.
    updater.checkForUpdatesFromMenu({ targetTag: `v${VERSION}`, channel: 'stable' })
    await vi.advanceTimersByTimeAsync(0)
    expect(jsUpdater.allowDowngrade).toBe(true)

    updater.downloadUpdate()
    expect(jsUpdater.downloadUpdate).not.toHaveBeenCalled()
    expect(prepareThisProcessShipItStaging).not.toHaveBeenCalled()
    expect(jsUpdater.allowDowngrade).toBe(false)
    expect(updater.getUpdateStatus()).toMatchObject({
      state: 'error',
      failurePhase: 'download',
      messageCode: 'macExternalVolumeManualUpdate',
      version: VERSION,
      retryable: false
    })
    expect(updater.getInstallReadiness(VERSION)).toEqual({ ok: false, reason: 'version-mismatch' })
  })

  it('refuses install readiness and manual quitAndInstall when a downloaded bundle becomes cross-volume', async () => {
    const parentDir = join(root, 'apps')
    const bundlePath = join(parentDir, 'Orca.app')
    process.execPath = createBundleExecPath(bundlePath)
    devOverrides.set(path.resolve(cachesDir), 100)
    devOverrides.set(path.resolve(bundlePath), 100)
    devOverrides.set(path.resolve(parentDir), 100)

    const updater = createUpdater()
    updater.checkForUpdatesFromMenu()
    await vi.advanceTimersByTimeAsync(0)
    updater.downloadUpdate()
    await vi.advanceTimersByTimeAsync(0)
    jsUpdater.emit('update-downloaded', { version: VERSION })
    autoUpdater.emit('update-downloaded')
    expect(updater.getInstallReadiness(VERSION)).toEqual({ ok: true })

    // Simulate bundle residing on a different volume at install time.
    devOverrides.set(path.resolve(bundlePath), 200)
    devOverrides.set(path.resolve(parentDir), 200)

    expect(updater.getInstallReadiness(VERSION)).toEqual({
      ok: false,
      reason: 'unsupported-install'
    })
    windowSend.mockClear()
    expect(updater.quitAndInstall('manual')).toEqual({
      accepted: false,
      reason: 'unsupported-install'
    })
    expect(windowSend).toHaveBeenCalledWith('updater:quitAndInstallAborted')
    expect(jsUpdater.quitAndInstall).not.toHaveBeenCalled()
    expect(updater.getUpdateStatus()).toMatchObject({
      state: 'error',
      failurePhase: 'install',
      messageCode: 'macExternalVolumeManualUpdate',
      version: VERSION,
      retryable: false
    })
  })

  it('rejects a symlinked bundle whose parent directory is on a different volume than the ShipIt cache', async () => {
    const targetBundle = join(root, 'startup-vol', 'Orca.app')
    createBundleExecPath(targetBundle)
    const externalParent = join(root, 'external-parent')
    mkdirSync(externalParent, { recursive: true })
    const symlinkBundle = join(externalParent, 'Orca.app')
    symlinkSync(targetBundle, symlinkBundle)
    process.execPath = join(symlinkBundle, 'Contents', 'MacOS', 'Orca')

    devOverrides.set(path.resolve(cachesDir), 100)
    devOverrides.set(path.resolve(symlinkBundle), 100)
    devOverrides.set(path.resolve(externalParent), 200)

    const updater = createUpdater()
    expect(updater.getRemoteServerUpdateSupport()).toEqual({
      installMode: 'interactive',
      automatic: false,
      reason: 'manual-service-update-required'
    })
    updater.checkForUpdatesFromMenu()
    await vi.advanceTimersByTimeAsync(0)
    updater.downloadUpdate()
    expect(jsUpdater.downloadUpdate).not.toHaveBeenCalled()
    expect(updater.getUpdateStatus()).toMatchObject({
      state: 'error',
      failurePhase: 'download',
      messageCode: 'macExternalVolumeManualUpdate',
      version: VERSION,
      retryable: false
    })
  })

  it('allows automatic remote updates, readiness, and downloads for same-volume macOS bundles', async () => {
    const parentDir = join(root, 'startup-apps')
    const bundlePath = join(parentDir, 'Orca.app')
    process.execPath = createBundleExecPath(bundlePath)
    devOverrides.set(path.resolve(cachesDir), 100)
    devOverrides.set(path.resolve(bundlePath), 100)
    devOverrides.set(path.resolve(parentDir), 100)

    const updater = createUpdater()
    expect(updater.getRemoteServerUpdateSupport()).toEqual({
      installMode: 'interactive',
      automatic: true,
      reason: 'available'
    })

    updater.checkForUpdatesFromMenu()
    await vi.advanceTimersByTimeAsync(0)
    updater.downloadUpdate()
    await vi.advanceTimersByTimeAsync(0)
    expect(jsUpdater.downloadUpdate).toHaveBeenCalledTimes(1)

    jsUpdater.emit('update-downloaded', { version: VERSION })
    autoUpdater.emit('update-downloaded')
    expect(updater.getInstallReadiness(VERSION)).toEqual({ ok: true })
  })

  it('returns false on non-macOS platforms, non-app execPaths, and nonexistent bundle paths', async () => {
    const { isMacCrossVolumeInstall } = await import('./macos-external-volume-install')
    const externalParent = join(root, 'external-non-mac')
    const bundlePath = join(externalParent, 'Orca.app')
    const execPath = createBundleExecPath(bundlePath)
    devOverrides.set(path.resolve(cachesDir), 100)
    devOverrides.set(path.resolve(bundlePath), 200)
    devOverrides.set(path.resolve(externalParent), 200)

    // Non-macOS platform returns false even when devs differ.
    process.execPath = execPath
    setProcessPlatform('linux')
    expect(isMacCrossVolumeInstall()).toBe(false)

    // Non-.app/Contents/MacOS execPath returns false on darwin.
    setProcessPlatform('darwin')
    process.execPath = join(externalParent, 'orca-binary')
    expect(isMacCrossVolumeInstall()).toBe(false)

    // Synthetic nonexistent .app path returns false without walking upward.
    process.execPath = join(root, 'missing-volume', 'Orca.app', 'Contents', 'MacOS', 'Orca')
    expect(isMacCrossVolumeInstall()).toBe(false)
  })
})
