import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { UpdateStatus } from '../../../shared/updater/update-status-types'
import type { UpdateInstallMode } from './updater-state'
import { UpdaterSetup } from './updater-setup'

const { packageType, wslMoveInstallHold, hasAutomaticInstallBlockingWork } = vi.hoisted(() => ({
  packageType: { value: 'non-root' },
  wslMoveInstallHold: vi.fn<() => { lifecycleEvent: string; message: string } | null>(),
  hasAutomaticInstallBlockingWork: vi.fn(() => true)
}))

vi.mock('electron', () => ({
  app: Object.assign(new EventEmitter(), { isPackaged: true, getVersion: () => '1.0.0' }),
  autoUpdater: new EventEmitter(),
  powerMonitor: new EventEmitter()
}))
vi.mock('../linux-package/linux-update-package-type', () => ({
  getLinuxPackageType: () => packageType.value,
  getLinuxRootPackageType: () => null,
  isExternallyManagedLinuxInstall: () => false
}))
vi.mock('./updater-wsl-move-install-hold', () => ({ wslMoveInstallHold }))
vi.mock('./automatic-install-blocking-work', () => ({ hasAutomaticInstallBlockingWork }))
vi.mock('../mac-install/macos-shipit-scheduling', () => ({ configureMacShipItScheduling: vi.fn() }))
vi.mock('../updater-lifecycle-diagnostics', () => ({ recordUpdaterLifecycle: vi.fn() }))

class TestUpdater extends UpdaterSetup {
  teamAllows = true
  teamHolds = 0

  arrange(status: UpdateStatus, availableVersion: string | null): void {
    this.currentStatus = status
    this.availableVersion = availableVersion
  }
  setInstallMode(mode: UpdateInstallMode): void {
    this.updateInstallMode = mode
  }
  selectLocalBuild(): void {
    this.localBuildSelectionInProgress = true
  }
  protected override allowsCurrentTeamUpdate(): boolean {
    return this.teamAllows
  }
  protected override holdUpdateForTeamPolicy(): boolean {
    this.teamHolds += 1
    return !this.teamAllows
  }
}

function readyUpdater(): TestUpdater {
  const updater = new TestUpdater()
  updater.arrange({ state: 'downloaded', version: '1.1.0' }, '1.1.0')
  return updater
}

describe('updater install readiness and admission', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')
    packageType.value = 'non-root'
    wslMoveInstallHold.mockReset().mockReturnValue(null)
  })

  afterEach(() => {
    vi.clearAllTimers()
    vi.restoreAllMocks()
    vi.useRealTimers()
  })

  it('previews a manual restart without holding, aborting, or publishing status', () => {
    const updater = readyUpdater()
    // Automatic-only blocking work never blocks a manual restart.
    expect(updater.getInstallReadiness('1.1.0')).toEqual({ ok: true })
    expect(updater.getInstallReadiness('1.2.0')).toEqual({ ok: false, reason: 'version-mismatch' })

    updater.teamAllows = false
    expect(updater.getInstallReadiness('1.1.0')).toEqual({ ok: false, reason: 'team-policy' })
    expect(updater.teamHolds).toBe(0)
    expect(updater.getUpdateStatus()).toMatchObject({ state: 'downloaded', version: '1.1.0' })
  })

  it('reports unsupported installs, the WSL hold, and in-progress selection', () => {
    for (const marker of ['deb', 'rpm', 'unusable']) {
      packageType.value = marker
      expect(readyUpdater().getInstallReadiness('1.1.0')).toEqual({
        ok: false,
        reason: 'unsupported-install'
      })
    }
    packageType.value = 'non-root'

    const serve = readyUpdater()
    serve.setInstallMode('unsupported-headless-serve')
    expect(serve.getInstallReadiness('1.1.0')).toEqual({ ok: false, reason: 'unsupported-install' })

    wslMoveInstallHold.mockReturnValue({ lifecycleEvent: 'held', message: 'held' })
    expect(readyUpdater().getInstallReadiness('1.1.0')).toEqual({
      ok: false,
      reason: 'wsl-move-hold'
    })

    const selecting = readyUpdater()
    selecting.selectLocalBuild()
    expect(selecting.getInstallReadiness('1.1.0')).toEqual({ ok: false, reason: 'busy' })
  })

  it('answers every manual restart instead of returning silently', () => {
    const updater = readyUpdater()
    expect(updater.quitAndInstall('manual')).toEqual({ accepted: true })
    // A repeat request joins the admitted install instead of refusing (which would abort it).
    expect(updater.quitAndInstall('manual')).toEqual({ accepted: true, deferred: true })
    expect(updater.getInstallReadiness('1.1.0')).toEqual({ ok: false, reason: 'busy' })

    const selecting = readyUpdater()
    selecting.selectLocalBuild()
    expect(selecting.quitAndInstall('manual')).toEqual({ accepted: false, reason: 'busy' })

    const held = readyUpdater()
    held.teamAllows = false
    expect(held.quitAndInstall('manual')).toEqual({ accepted: false, reason: 'team-policy' })

    const serve = readyUpdater()
    serve.setInstallMode('unsupported-headless-serve')
    expect(serve.quitAndInstall('manual')).toEqual({
      accepted: false,
      reason: 'unsupported-install'
    })
  })

  it('refuses a manual restart once a background check cleared or re-offered the download', () => {
    const cleared = new TestUpdater()
    cleared.arrange({ state: 'downloaded', version: '1.1.0' }, null)
    const reoffered = new TestUpdater()
    reoffered.arrange({ state: 'available', version: '1.1.0', changelog: null }, '1.1.0')
    for (const updater of [cleared, reoffered]) {
      expect(updater.quitAndInstall('manual')).toEqual({
        accepted: false,
        reason: 'version-mismatch'
      })
      expect(updater.getInstallReadiness('1.1.0')).toEqual({
        ok: false,
        reason: 'version-mismatch'
      })
    }
  })

  it('still admits a manual install retry after a failed install', () => {
    const updater = new TestUpdater()
    updater.arrange(
      { state: 'error', message: 'failed', version: '1.1.0', retryAction: 'install' },
      '1.1.0'
    )
    expect(updater.getInstallReadiness('1.1.0')).toEqual({ ok: true })
    expect(updater.quitAndInstall('manual')).toEqual({ accepted: true })
  })
})
