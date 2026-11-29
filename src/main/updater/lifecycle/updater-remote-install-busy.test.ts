import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { UpdateInstallMode } from './updater-state'

const mac = vi.hoisted(() => ({ installRequested: false }))

vi.mock('electron', async () => {
  const { EventEmitter } = await import('node:events')
  return {
    app: Object.assign(new EventEmitter(), { isPackaged: true, getVersion: () => '1.0.0' }),
    autoUpdater: new EventEmitter(),
    powerMonitor: new EventEmitter()
  }
})
vi.mock('../mac-install/updater-mac-install', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  isMacInstallRequested: () => mac.installRequested
}))
vi.mock('../linux-package/linux-update-package-type', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getLinuxPackageType: () => null
}))

const { UpdaterSetup } = await import('./updater-setup')
const { resetMacInstallState } = await import('../mac-install/updater-mac-install')

const RUNTIME = 'runtime-fake-a'
const BUSY = /already updating/
const MODES: UpdateInstallMode[] = ['interactive', 'supervised-headless-serve']

// The real updater; its armed handoff timer is cleared before it fires, so nothing quits.
class Updater extends UpdaterSetup {
  ready(mode: UpdateInstallMode): this {
    this.autoUpdaterInitialized = true
    this.updateInstallMode = mode
    this.currentStatus = { state: 'downloaded', version: '1.0.1' }
    this.availableVersion = '1.0.1'
    return this
  }

  selectingBuild(kind: 'local' | 'pinned'): this {
    if (kind === 'local') {
      this.localBuildSelectionInProgress = true
    } else {
      this.pinnedBuildSelectionInProgress = true
    }
    return this
  }

  offering(availableVersion: string | null, statusVersion = '1.0.1'): this {
    this.availableVersion = availableVersion
    this.currentStatus = { state: 'downloaded', version: statusVersion }
    return this
  }

  handoff() {
    return {
      status: this.currentStatus,
      armed: this.pendingQuitAndInstallTimer !== null,
      inProgress: this.quitAndInstallInProgress
    }
  }

  dispose(): void {
    if (this.pendingQuitAndInstallTimer) {
      clearTimeout(this.pendingQuitAndInstallTimer)
      this.pendingQuitAndInstallTimer = null
    }
  }
}

const updaters: Updater[] = []
const updater = (mode: UpdateInstallMode): Updater => {
  const created = new Updater().ready(mode)
  updaters.push(created)
  return created
}

beforeEach(() => {
  mac.installRequested = false
})
afterEach(() => {
  updaters.splice(0).forEach((created) => created.dispose())
  resetMacInstallState()
})

describe.each(MODES)('remote install admission in %s mode', (mode) => {
  // quitAndInstall returns without starting in each case; a remote caller must hear busy, not accepted.
  it.each([
    ['a local build is being selected', (target: Updater) => target.selectingBuild('local')],
    ['a pinned build is being selected', (target: Updater) => target.selectingBuild('pinned')],
    [
      'a macOS install is already requested',
      (target: Updater) => {
        mac.installRequested = true
        return target
      }
    ]
  ])('refuses as busy, starting nothing, while %s', (_name, arrange) => {
    const target = arrange(updater(mode))
    const before = target.handoff()
    expect(() => target.installRemoteServerUpdate(RUNTIME)).toThrow(BUSY)
    expect(target.handoff()).toEqual(before)
    expect(before.armed).toBe(false)
  })

  it('accepts only by arming the real handoff (control)', () => {
    const target = updater(mode)
    expect(target.installRemoteServerUpdate(RUNTIME)).toEqual({
      accepted: true,
      fromVersion: '1.0.0',
      targetVersion: '1.0.1',
      runtimeId: RUNTIME
    })
    expect(target.handoff().armed).toBe(true)
  })

  it('names the version quitAndInstall installs, not the status line', () => {
    const target = updater(mode).offering('1.0.2')
    expect(target.installRemoteServerUpdate(RUNTIME)).toMatchObject({ targetVersion: '1.0.2' })
    expect(target.handoff().armed).toBe(true)
  })

  it('refuses a download with no installable version, starting nothing', () => {
    const target = updater(mode).offering(null, '')
    expect(() => target.installRemoteServerUpdate(RUNTIME)).toThrow('remote_update_not_downloaded')
    expect(target.handoff().armed).toBe(false)
  })

  it('still refuses as busy once a handoff is armed (control)', () => {
    const target = updater(mode)
    target.installRemoteServerUpdate(RUNTIME)
    expect(() => target.installRemoteServerUpdate(RUNTIME)).toThrow(BUSY)
  })
})
