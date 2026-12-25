import { EventEmitter } from 'node:events'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

vi.mock('electron', async () => {
  const { EventEmitter } = await import('node:events')
  return {
    app: Object.assign(new EventEmitter(), { isPackaged: true, getVersion: () => '1.4.261' }),
    autoUpdater: new EventEmitter(),
    powerMonitor: new EventEmitter()
  }
})
vi.mock('../mac-install/macos-shipit-scheduling', () => ({
  configureMacShipItScheduling: () => {}
}))
// Inactive like electron-updater's AppImage updater without $APPIMAGE: a check resolves null.
const jsUpdater = Object.assign(new EventEmitter(), {
  setFeedURL: vi.fn(),
  checkForUpdates: vi.fn(async (): Promise<unknown> => null)
})
vi.mock('../electron-updater-loader', () => ({ loadElectronAutoUpdater: () => jsUpdater }))

const NOW = Date.UTC(2026, 10, 27, 12)
const original = {
  platform: process.platform,
  resourcesPath: process.resourcesPath,
  appImage: process.env.APPIMAGE
}
let root: string

function defineProcessValue(key: 'platform' | 'resourcesPath', value: string): void {
  Object.defineProperty(process, key, { value, configurable: true })
}

/** An AppImage-marked copy, launched with or without $APPIMAGE. */
async function createUpdater(appImage: string | undefined) {
  const resourcesPath = join(root, 'resources')
  mkdirSync(resourcesPath, { recursive: true })
  writeFileSync(join(resourcesPath, 'package-type'), 'AppImage\n')
  defineProcessValue('resourcesPath', resourcesPath)
  if (appImage === undefined) {
    delete process.env.APPIMAGE
  } else {
    process.env.APPIMAGE = appImage
  }
  // The package type is cached in module state; each case needs a fresh read.
  vi.resetModules()
  const { UpdaterSetup } = await import('./updater-setup')
  const updater = new UpdaterSetup()
  // A check recorded at the frozen clock keeps the startup background check from running.
  updater.setupAutoUpdater(null, { getLastUpdateCheckAt: () => NOW })
  return updater
}

// Load the updater graph during collection, outside per-test timeouts; cases only re-evaluate it.
await import('./updater-setup')

beforeEach(() => {
  vi.useFakeTimers({ now: NOW })
  root = mkdtempSync(join(tmpdir(), 'orca-appimage-target-'))
  defineProcessValue('platform', 'linux')
  jsUpdater.checkForUpdates.mockClear()
})

afterEach(() => {
  vi.clearAllTimers()
  vi.useRealTimers()
  defineProcessValue('platform', original.platform)
  defineProcessValue('resourcesPath', original.resourcesPath)
  if (original.appImage === undefined) {
    delete process.env.APPIMAGE
  } else {
    process.env.APPIMAGE = original.appImage
  }
  jsUpdater.removeAllListeners()
  rmSync(root, { recursive: true, force: true })
})

it('reports a manual update for an AppImage-marked copy launched without $APPIMAGE', async () => {
  const updater = await createUpdater(undefined)

  expect(updater.getRemoteServerUpdateSupport()).toEqual({
    installMode: 'interactive',
    automatic: false,
    reason: 'manual-service-update-required',
    distribution: { kind: 'app', arch: process.arch }
  })
  // Refused outright, never settled as "not available" by the inactive updater.
  expect(() => updater.checkForRemoteServerUpdate('runtime-1')).toThrow(
    'remote_update_manual_required'
  )
  expect(jsUpdater.checkForUpdates).not.toHaveBeenCalled()
})

it('keeps automatic remote updates for a copy launched from its AppImage', async () => {
  const updater = await createUpdater(join(root, 'orca-linux.AppImage'))

  expect(updater.getRemoteServerUpdateSupport()).toEqual({
    installMode: 'interactive',
    automatic: true,
    reason: 'available',
    distribution: { kind: 'app', arch: process.arch }
  })
})
