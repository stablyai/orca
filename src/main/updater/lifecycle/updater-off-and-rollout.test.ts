import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AutomaticUpdateMode } from '../../../shared/updater/automatic-update-mode'
import type { TeamUpdatePolicy } from '../releases/updater-release-policy'
import type * as NudgeCampaign from '../nudges/nudge-campaign'
import type * as PrereleaseFeed from '../releases/updater-prerelease-feed'
import type { UpdaterSetup } from './updater-setup'

type ReadyFeed = { state: 'ready'; tags: string[] }

const fromPartition = vi.fn()
const { autoUpdater, nativeUpdater, fetchNudge, fetchNewerReleaseTagsWithReadiness } =
  await vi.hoisted(async () => {
    const { EventEmitter } = await import('node:events')
    return {
      autoUpdater: Object.assign(new EventEmitter(), {
        setFeedURL: vi.fn(),
        checkForUpdates: vi.fn<() => Promise<unknown>>(async () => undefined),
        downloadUpdate: vi.fn(async () => []),
        quitAndInstall: vi.fn()
      }),
      nativeUpdater: new EventEmitter(),
      fetchNudge: vi.fn<() => Promise<{ id: string; minVersion?: string } | null>>(async () => ({
        id: 'campaign-1',
        minVersion: '1.0.0'
      })),
      fetchNewerReleaseTagsWithReadiness: vi.fn<() => Promise<ReadyFeed>>()
    }
  })

vi.mock('electron', () => ({
  app: Object.assign(new EventEmitter(), { isPackaged: true, getVersion: () => '1.0.0' }),
  session: { fromPartition },
  autoUpdater: nativeUpdater,
  powerMonitor: new EventEmitter()
}))
vi.mock('../electron-updater-loader', () => ({ loadElectronAutoUpdater: () => autoUpdater }))
vi.mock('../mac-install/macos-shipit-scheduling', () => ({ configureMacShipItScheduling: vi.fn() }))
vi.mock('../linux-package/linux-update-package-type', () => ({
  getLinuxPackageType: () => 'non-root',
  getLinuxRootPackageType: () => null,
  isExternallyManagedLinuxInstall: () => false
}))
vi.mock('../nudges/nudge-campaign', async (original) => ({
  ...(await original<typeof NudgeCampaign>()),
  fetchNudge
}))
vi.mock('../releases/updater-prerelease-feed', async (original) => ({
  ...(await original<typeof PrereleaseFeed>()),
  fetchNewerReleaseTagsWithReadiness
}))
vi.mock('../releases/updater-changelog', () => ({ fetchChangelog: async () => null }))
vi.mock('../updater-lifecycle-diagnostics', () => ({ recordUpdaterLifecycle: vi.fn() }))

describe('updater off/team-disable cancellation and rollout-flags polling', () => {
  let updater: UpdaterSetup

  beforeEach(async () => {
    vi.resetModules()
    vi.useFakeTimers()
    autoUpdater.removeAllListeners()
    nativeUpdater.removeAllListeners()
    fromPartition.mockReset().mockReturnValue({
      webRequest: { onBeforeRequest: vi.fn() },
      setProxy: async () => {}
    })
    autoUpdater.checkForUpdates.mockClear()
    fetchNudge.mockClear()
    fetchNewerReleaseTagsWithReadiness.mockReset().mockResolvedValue({
      state: 'ready',
      tags: ['v1.1.0']
    })

    const { applyProxyToElectronUpdaterSession } = await import('./electron-updater-proxy-session')
    await applyProxyToElectronUpdaterSession({ httpProxyUrl: 'http://proxy.test:8080' })
    const setup = await import('./updater-setup')
    updater = new setup.UpdaterSetup()
  })

  afterEach(() => {
    vi.restoreAllMocks()
    vi.useRealTimers()
  })

  it.each([
    { change: 'updates remain enabled', launches: 1 },
    { change: 'automatic updates turn off', launches: 0 },
    { change: 'team policy disables updates', launches: 0 }
  ])('gates the launch when $change during preflight', async ({ change, launches }) => {
    const preflight = Promise.withResolvers<ReadyFeed>()
    fetchNewerReleaseTagsWithReadiness.mockReturnValueOnce(preflight.promise)
    fetchNudge.mockResolvedValueOnce(null)

    let mode: AutomaticUpdateMode = 'notify'
    let policy: TeamUpdatePolicy | undefined
    let onPolicyChanged!: () => void
    updater.setupAutoUpdater(null, {
      getAutomaticUpdateMode: () => mode,
      getTeamUpdatePolicy: () => policy,
      onTeamUpdatePolicyChanged: (listener) => {
        onPolicyChanged = listener
      },
      getLastUpdateCheckAt: Date.now
    })

    updater.checkForUpdates()
    expect(fetchNewerReleaseTagsWithReadiness).toHaveBeenCalledTimes(1)
    expect(fromPartition).not.toHaveBeenCalled()
    expect(autoUpdater.checkForUpdates).not.toHaveBeenCalled()
    if (change === 'automatic updates turn off') {
      mode = 'off'
      updater.applyAutomaticUpdatesSetting()
    } else if (change === 'team policy disables updates') {
      policy = { orgIds: ['org-1'], disableUpdates: true }
      onPolicyChanged()
    }

    preflight.resolve({ state: 'ready', tags: ['v1.1.0'] })
    await vi.advanceTimersByTimeAsync(0)

    expect(fromPartition).toHaveBeenCalledTimes(launches)
    expect(autoUpdater.checkForUpdates).toHaveBeenCalledTimes(launches)
  })

  it('keeps polling nudge.json for rollout flags when updates are off without launching checks', async () => {
    updater.setupAutoUpdater(null, {
      getAutomaticUpdateMode: () => 'off',
      getLastUpdateCheckAt: Date.now
    })

    await vi.advanceTimersByTimeAsync(0)
    expect(fetchNudge).toHaveBeenCalledTimes(1)
    expect(autoUpdater.checkForUpdates).not.toHaveBeenCalled()

    // Polling timer stays armed so rollout flags and kill switches still refresh.
    await vi.advanceTimersByTimeAsync(30 * 60 * 1000)
    expect(fetchNudge).toHaveBeenCalledTimes(2)
    expect(fetchNewerReleaseTagsWithReadiness).not.toHaveBeenCalled()
    expect(autoUpdater.checkForUpdates).not.toHaveBeenCalled()
    expect(fromPartition).not.toHaveBeenCalled()
  })

  it('keeps a failed download retryable but never replaces the notice for a refused one', async () => {
    let policy: TeamUpdatePolicy | undefined
    let onPolicyChanged!: () => void
    updater.setupAutoUpdater(null, {
      getAutomaticUpdateMode: () => 'notify',
      getTeamUpdatePolicy: () => policy,
      onTeamUpdatePolicyChanged: (listener) => {
        onPolicyChanged = listener
      },
      getLastUpdateCheckAt: Date.now
    })
    const startDownload = (): ((message: string) => Promise<void>) => {
      const download = Promise.withResolvers<never[]>()
      autoUpdater.downloadUpdate.mockReturnValueOnce(download.promise)
      updater.downloadUpdate()
      return async (message) => {
        const failure = new Error(message)
        autoUpdater.emit('error', failure)
        download.reject(failure)
        await vi.advanceTimersByTimeAsync(0)
      }
    }

    updater.checkForUpdates()
    await vi.advanceTimersByTimeAsync(0)
    autoUpdater.emit('checking-for-update')
    autoUpdater.emit('update-available', { version: '1.1.0' })
    await vi.advanceTimersByTimeAsync(0)
    await startDownload()('connection reset')
    expect(updater.getUpdateStatus()).toMatchObject({ state: 'error', message: 'connection reset' })

    const failDownload = startDownload()
    autoUpdater.emit('download-progress', { percent: 30 })
    expect(updater.getUpdateStatus()).toMatchObject({ state: 'downloading', version: '1.1.0' })

    policy = { orgIds: ['org-1'], disableUpdates: true }
    onPolicyChanged()
    const notice = updater.getUpdateStatus()
    expect(notice).toMatchObject({ state: 'error', messageCode: 'teamUpdatePolicy' })

    autoUpdater.emit('download-progress', { percent: 60 })
    expect(updater.getUpdateStatus()).toEqual(notice)
    await failDownload('connection reset')
    expect(updater.getUpdateStatus()).toEqual(notice)
  })
})
