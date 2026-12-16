import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AutomaticUpdateMode } from '../../../shared/updater/automatic-update-mode'
import type { TeamUpdatePolicy } from '../releases/updater-release-policy'
import type * as NudgeCampaign from '../nudges/nudge-campaign'
import type * as PrereleaseFeed from '../releases/updater-prerelease-feed'
import { session } from 'electron'
import { UpdaterSetup } from './updater-setup'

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
      fetchNewerReleaseTagsWithReadiness: vi.fn<() => Promise<{ state: 'ready'; tags: string[] }>>(
        async () => ({ state: 'ready', tags: ['v1.1.0'] })
      )
    }
  })

vi.mock('electron', () => ({
  app: Object.assign(new EventEmitter(), { isPackaged: true, getVersion: () => '1.0.0' }),
  session: { fromPartition: vi.fn() },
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
  beforeEach(() => {
    vi.useFakeTimers()
    autoUpdater.removeAllListeners()
    nativeUpdater.removeAllListeners()
    vi.mocked(session.fromPartition).mockClear()
    autoUpdater.checkForUpdates.mockClear()
    fetchNudge.mockClear()
    fetchNewerReleaseTagsWithReadiness.mockReset().mockResolvedValue({
      state: 'ready',
      tags: ['v1.1.0']
    })
  })

  afterEach(() => {
    vi.restoreAllMocks()
    vi.useRealTimers()
  })

  it('cancels an in-flight preflight check when automatic updates are turned off', async () => {
    let resolvePreflight!: (value: { state: 'ready'; tags: string[] }) => void
    fetchNewerReleaseTagsWithReadiness.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolvePreflight = resolve
        })
    )

    let mode: AutomaticUpdateMode = 'notify'
    const updater = new UpdaterSetup()
    updater.setupAutoUpdater(null, {
      getAutomaticUpdateMode: () => mode,
      getLastUpdateCheckAt: Date.now
    })

    updater.checkForUpdates()
    mode = 'off'
    updater.applyAutomaticUpdatesSetting()

    resolvePreflight({ state: 'ready', tags: ['v1.1.0'] })
    await vi.advanceTimersByTimeAsync(0)

    expect(autoUpdater.checkForUpdates).not.toHaveBeenCalled()
    expect(session.fromPartition).not.toHaveBeenCalled()
  })

  it('cancels an in-flight preflight check when team policy disables updates', async () => {
    let resolvePreflight!: (value: { state: 'ready'; tags: string[] }) => void
    fetchNewerReleaseTagsWithReadiness.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolvePreflight = resolve
        })
    )

    let policy: TeamUpdatePolicy | undefined
    let onPolicyChanged: (() => void) | undefined
    const updater = new UpdaterSetup()
    updater.setupAutoUpdater(null, {
      getAutomaticUpdateMode: () => 'notify',
      getTeamUpdatePolicy: () => policy,
      onTeamUpdatePolicyChanged: (listener) => {
        onPolicyChanged = listener
      },
      getLastUpdateCheckAt: Date.now
    })

    updater.checkForUpdates()
    policy = { orgIds: ['org-1'], disableUpdates: true }
    onPolicyChanged?.()

    resolvePreflight({ state: 'ready', tags: ['v1.1.0'] })
    await vi.advanceTimersByTimeAsync(0)

    expect(autoUpdater.checkForUpdates).not.toHaveBeenCalled()
    expect(session.fromPartition).not.toHaveBeenCalled()
  })

  it('keeps polling nudge.json for rollout flags when updates are off without launching checks', async () => {
    const updater = new UpdaterSetup()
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
    expect(autoUpdater.checkForUpdates).not.toHaveBeenCalled()
    expect(session.fromPartition).not.toHaveBeenCalled()
  })
})
