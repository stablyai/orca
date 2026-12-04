import { EventEmitter } from 'node:events'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  REMOTE_SERVER_UPDATE_CAPABILITY,
  REMOTE_SERVER_UPDATE_PINNED_CAPABILITY
} from '../../../shared/remote-runtime/host-catalog/remote-server-update'
import type { RuntimeStatus } from '../../../shared/remote-runtime/session-graph/runtime-session-contracts'

const { netFetchMock, netRequestMock } = vi.hoisted(() => ({
  netFetchMock: vi.fn(),
  netRequestMock: vi.fn()
}))

vi.mock('electron', () => ({
  app: { isPackaged: true, getVersion: () => '2.0.0' },
  net: { fetch: netFetchMock, request: netRequestMock }
}))

import { enforceRemoteServerUpdaterPolicy } from '../../ipc/runtime-environments/connectivity/remote-server-updater-policy-gate'
import { UpdaterSetup } from '../lifecycle/updater-setup'
import {
  applyClientUpdatePolicyToStatus,
  resolveRemoteServerReleaseTarget,
  validatePinnedInstallPolicy,
  type RemoteServerPolicyContext
} from './remote-server-release-policy'
import { fetchNewerReleaseTagsWithReadiness } from './updater-prerelease-feed'
import { resolveHostPinnedRemoteTarget } from './updater-pinned-remote-target'
import {
  isLinuxHeadlessServerTarget,
  ORCA_SERVER_SHA256SUMS_ASSET
} from './updater-release-readiness'

const DAY_MS = 24 * 60 * 60 * 1000
const NOW = Date.UTC(2026, 11, 1)

function makeStatus(overrides: Partial<RuntimeStatus> = {}): RuntimeStatus {
  return {
    runtimeId: 'rt_1',
    rendererGraphEpoch: 1,
    graphStatus: 'ready',
    authoritativeWindowId: null,
    desktopWindowStatus: 'available',
    liveTabCount: 0,
    liveLeafCount: 0,
    runtimeProtocolVersion: 3,
    minCompatibleRuntimeClientVersion: 2,
    appVersion: '2.0.0',
    hostPlatform: 'linux',
    capabilities: [REMOTE_SERVER_UPDATE_CAPABILITY, REMOTE_SERVER_UPDATE_PINNED_CAPABILITY],
    remoteUpdateSupport: {
      installMode: 'interactive',
      automatic: true,
      reason: 'available'
    },
    ...overrides
  }
}

describe('applyClientUpdatePolicyToStatus', () => {
  it('downgrades older hosts lacking pinned capability to manual when team policy is active', () => {
    const olderHost = makeStatus({ capabilities: [REMOTE_SERVER_UPDATE_CAPABILITY] })
    for (const teamPolicy of [
      { orgIds: ['org'], updateDelayDays: 7 },
      { orgIds: ['org'], minimumVersion: '2.1.0' },
      { orgIds: ['org'], updateChannel: 'stable' as const }
    ]) {
      const result = applyClientUpdatePolicyToStatus(olderHost, {
        teamPolicy,
        emergencyFloor: null,
        memberChannel: null,
        getUpdateDelayDays: () => 0
      })
      expect(result.remoteUpdateSupport).toEqual({
        installMode: 'interactive',
        automatic: false,
        reason: 'pinned-update-unsupported'
      })
    }

    const disabledOlder = applyClientUpdatePolicyToStatus(olderHost, {
      teamPolicy: { orgIds: ['org'], disableUpdates: true },
      emergencyFloor: null,
      memberChannel: null,
      getUpdateDelayDays: () => 0
    })
    expect(disabledOlder.remoteUpdateSupport).toEqual({
      installMode: 'interactive',
      automatic: false,
      reason: 'updates-disabled-by-policy'
    })
  })

  it('leaves older hosts unchanged when no team policy is active', () => {
    const olderHost = makeStatus({ capabilities: [REMOTE_SERVER_UPDATE_CAPABILITY] })
    const result = applyClientUpdatePolicyToStatus(olderHost, {
      emergencyFloor: null,
      memberChannel: null,
      getUpdateDelayDays: () => 7
    })
    expect(result).toBe(olderHost)
  })

  it('marks pinned-capable hosts disabled when team policy disables updates, unless below minimumVersion', () => {
    const host = makeStatus({ appVersion: '2.0.0' })
    const result = applyClientUpdatePolicyToStatus(host, {
      teamPolicy: { orgIds: ['org'], disableUpdates: true },
      emergencyFloor: null,
      memberChannel: null,
      getUpdateDelayDays: () => 0
    })
    expect(result.remoteUpdateSupport).toEqual({
      installMode: 'interactive',
      automatic: false,
      reason: 'updates-disabled-by-policy'
    })

    const belowMin = applyClientUpdatePolicyToStatus(host, {
      teamPolicy: { orgIds: ['org'], disableUpdates: true, minimumVersion: '2.1.0' },
      emergencyFloor: null,
      memberChannel: null,
      getUpdateDelayDays: () => 0
    })
    expect(belowMin).toBe(host)

    const atMin = makeStatus({ appVersion: '2.1.0' })
    const atMinResult = applyClientUpdatePolicyToStatus(atMin, {
      teamPolicy: { orgIds: ['org'], disableUpdates: true, minimumVersion: '2.1.0' },
      emergencyFloor: null,
      memberChannel: null,
      getUpdateDelayDays: () => 0
    })
    expect(atMinResult.remoteUpdateSupport).toEqual({
      installMode: 'interactive',
      automatic: false,
      reason: 'updates-disabled-by-policy'
    })
  })
})

describe('resolveRemoteServerReleaseTarget', () => {
  it('holds newer releases under a 7-day delay without falling back to /releases/latest', async () => {
    const fetchLatestStableTag = vi.fn(async () => ({ tag: 'v2.2.0' }))
    const result = await resolveRemoteServerReleaseTarget(
      { currentVersion: '2.0.0', hostPlatform: 'linux', installMode: 'interactive' },
      {},
      {
        teamPolicy: { orgIds: ['org'], updateDelayDays: 7 },
        emergencyFloor: null,
        memberChannel: null,
        getUpdateDelayDays: () => 0
      },
      {
        now: () => NOW,
        fetchReleaseTags: async () => ({
          tags: [],
          state: 'no-newer',
          releaseDelay: {
            heldRelease: { tag: 'v2.2.0', version: '2.2.0', releasedAt: NOW - DAY_MS },
            isTagOldEnough: () => false
          }
        }),
        fetchLatestStableTag
      }
    )
    expect(result.kind).toBe('not-available')
    if (result.kind === 'not-available') {
      expect(result.delayedUpdate?.version).toBe('2.2.0')
      expect(result.delayedUpdate?.delayDays).toBe(7)
    }
    expect(fetchLatestStableTag).not.toHaveBeenCalled()
  })

  it('falls back to /releases/latest on Atom feed failure when team stable policy has zero delay', async () => {
    const fetchLatestStableTag = vi.fn(async () => ({ tag: 'v2.1.0' }))
    const result = await resolveRemoteServerReleaseTarget(
      { currentVersion: '2.0.0', hostPlatform: 'win32', installMode: 'interactive' },
      {},
      {
        teamPolicy: { orgIds: ['org'], updateChannel: 'stable' },
        emergencyFloor: null,
        memberChannel: null,
        getUpdateDelayDays: () => 0
      },
      {
        fetchReleaseTags: async () => ({
          tags: [],
          state: 'unavailable',
          unavailableReason: 'feed'
        }),
        fetchLatestStableTag
      }
    )
    expect(result).toEqual({ kind: 'target', targetTag: 'v2.1.0', delayedUpdate: null })
    expect(fetchLatestStableTag).toHaveBeenCalledTimes(1)
  })

  it('refuses immediately when disableUpdates is active unless emergency floor applies', async () => {
    const fetchReleaseTags = vi.fn(async () => ({ tags: ['v2.1.0'], state: 'ready' as const }))
    const disabled = await resolveRemoteServerReleaseTarget(
      { currentVersion: '2.0.0', hostPlatform: 'linux', installMode: 'interactive' },
      {},
      {
        teamPolicy: { orgIds: ['org'], disableUpdates: true },
        emergencyFloor: null,
        memberChannel: null,
        getUpdateDelayDays: () => 0
      },
      { fetchReleaseTags }
    )
    expect(disabled).toEqual({ kind: 'disabled' })
    expect(fetchReleaseTags).not.toHaveBeenCalled()

    const emergency = await resolveRemoteServerReleaseTarget(
      { currentVersion: '2.0.0', hostPlatform: 'linux', installMode: 'interactive' },
      {},
      {
        teamPolicy: { orgIds: ['org'], disableUpdates: true },
        emergencyFloor: '2.1.0',
        memberChannel: null,
        getUpdateDelayDays: () => 0
      },
      { fetchReleaseTags }
    )
    expect(emergency).toEqual({ kind: 'target', targetTag: 'v2.1.0', delayedUpdate: null })

    const requiredMin = await resolveRemoteServerReleaseTarget(
      { currentVersion: '2.0.0', hostPlatform: 'linux', installMode: 'interactive' },
      {},
      {
        teamPolicy: { orgIds: ['org'], disableUpdates: true, minimumVersion: '2.1.0' },
        emergencyFloor: null,
        memberChannel: null,
        getUpdateDelayDays: () => 0
      },
      { fetchReleaseTags }
    )
    expect(requiredMin).toEqual({ kind: 'target', targetTag: 'v2.1.0', delayedUpdate: null })

    const atMinDisabled = await resolveRemoteServerReleaseTarget(
      { currentVersion: '2.1.0', hostPlatform: 'linux', installMode: 'interactive' },
      {},
      {
        teamPolicy: { orgIds: ['org'], disableUpdates: true, minimumVersion: '2.1.0' },
        emergencyFloor: null,
        memberChannel: null,
        getUpdateDelayDays: () => 0
      },
      { fetchReleaseTags }
    )
    expect(atMinDisabled).toEqual({ kind: 'disabled' })
  })

  it('requires headless checksums only for Linux orcad servers, not supervised Linux Electron hosts', async () => {
    const seenRequiredAssets: (string | undefined)[] = []
    const run = (target: Parameters<typeof resolveRemoteServerReleaseTarget>[0]) =>
      resolveRemoteServerReleaseTarget(
        target,
        {},
        { emergencyFloor: null, memberChannel: null, getUpdateDelayDays: () => 0 },
        {
          fetchReleaseTags: async (_cur, _max, opts) => {
            seenRequiredAssets.push(opts?.requiredAsset)
            return { tags: ['v2.1.0'], state: 'ready' }
          }
        }
      )

    // Explicit orcad-server artifact and legacy blocked-window orcad hosts require headless checksums.
    await expect(
      run({
        currentVersion: '2.0.0',
        hostPlatform: 'linux',
        installMode: 'supervised-headless-serve',
        releaseArtifact: 'orcad-server',
        desktopWindowStatus: 'blocked'
      })
    ).resolves.toEqual({ kind: 'target', targetTag: 'v2.1.0', delayedUpdate: null })
    await expect(
      run({
        currentVersion: '2.0.0',
        hostPlatform: 'linux',
        installMode: 'supervised-headless-serve',
        desktopWindowStatus: 'blocked'
      })
    ).resolves.toEqual({ kind: 'target', targetTag: 'v2.1.0', delayedUpdate: null })

    // Supervised Linux Electron hosts (even with blocked desktop activation) use Electron manifests.
    await expect(
      run({
        currentVersion: '2.0.0',
        hostPlatform: 'linux',
        installMode: 'supervised-headless-serve',
        releaseArtifact: 'electron',
        desktopWindowStatus: 'blocked'
      })
    ).resolves.toEqual({ kind: 'target', targetTag: 'v2.1.0', delayedUpdate: null })
    await expect(
      run({
        currentVersion: '2.0.0',
        hostPlatform: 'linux',
        installMode: 'supervised-headless-serve',
        desktopWindowStatus: 'openable'
      })
    ).resolves.toEqual({ kind: 'target', targetTag: 'v2.1.0', delayedUpdate: null })

    expect(seenRequiredAssets).toEqual([
      ORCA_SERVER_SHA256SUMS_ASSET,
      ORCA_SERVER_SHA256SUMS_ASSET,
      undefined,
      undefined
    ])
    expect(
      isLinuxHeadlessServerTarget({
        hostPlatform: 'linux',
        installMode: 'supervised-headless-serve'
      })
    ).toBe(false)
    expect(
      isLinuxHeadlessServerTarget({
        hostPlatform: 'darwin',
        installMode: 'supervised-headless-serve',
        releaseArtifact: 'orcad-server',
        desktopWindowStatus: 'blocked'
      })
    ).toBe(false)
  })

  it('rejects a current-or-older lastGoodTag from fetchReleaseTags as not-ready', async () => {
    for (const staleTag of ['v2.0.0', 'v1.9.0']) {
      const result = await resolveRemoteServerReleaseTarget(
        {
          currentVersion: '2.0.0',
          hostPlatform: 'linux',
          installMode: 'supervised-headless-serve',
          releaseArtifact: 'orcad-server',
          desktopWindowStatus: 'blocked'
        },
        {},
        { emergencyFloor: null, memberChannel: null, getUpdateDelayDays: () => 0 },
        {
          fetchReleaseTags: async () => ({
            tags: [],
            state: 'not-ready',
            lastGoodTag: staleTag
          })
        }
      )
      expect(result).toEqual({ kind: 'not-ready' })
    }
  })

  describe('real feed + readiness probing', () => {
    const RELEASES = 'https://github.com/stablyai/orca/releases'

    afterEach(() => {
      netFetchMock.mockReset()
      netRequestMock.mockReset()
    })

    function serveFeedAndAssets(
      tags: string[],
      readyAssetsByTag: Record<string, string[]>
    ): string[] {
      const probedUrls: string[] = []
      netFetchMock.mockImplementation((url: string) => {
        if (url === `${RELEASES}.atom`) {
          const entries = tags
            .map((tag) => `<entry><link href="${RELEASES}/tag/${tag}"/></entry>`)
            .join('')
          return Promise.resolve(new Response(`<feed>${entries}</feed>`, { status: 200 }))
        }
        const match = url.match(/\/releases\/download\/([^/]+)\/(.+)$/)
        const tag = match ? decodeURIComponent(match[1]) : ''
        const asset = match ? decodeURIComponent(match[2]) : ''
        if (asset.endsWith('.yml') && readyAssetsByTag[tag]?.includes(asset)) {
          return Promise.resolve(
            new Response(`version: ${tag.replace(/^v/, '')}\npath: Orca-${tag}.zip\n`, {
              status: 200
            })
          )
        }
        return Promise.resolve(new Response('', { status: 404 }))
      })
      netRequestMock.mockImplementation(
        ({ url, redirect }: { url: string; redirect?: 'manual' | 'follow' }) => {
          probedUrls.push(url)
          const request = Object.assign(new EventEmitter(), {
            abort: () => {},
            end: () => {
              queueMicrotask(() => {
                const match = url.match(/\/releases\/download\/([^/]+)\/(.+)$/)
                const tag = match ? decodeURIComponent(match[1]) : ''
                const asset = match ? decodeURIComponent(match[2]) : ''
                if (readyAssetsByTag[tag]?.includes(asset)) {
                  if (redirect === 'follow') {
                    request.emit('response', { statusCode: 200 })
                  } else {
                    request.emit(
                      'redirect',
                      302,
                      'GET',
                      'https://objects.githubusercontent.com/asset'
                    )
                  }
                } else {
                  request.emit('response', { statusCode: 404 })
                }
              })
            }
          })
          return request
        }
      )
      return probedUrls
    }

    it('reports releaseNotReady instead of choosing current version as lastGoodTag when server checksums are missing', async () => {
      const probedUrls = serveFeedAndAssets(['v2.1.0', 'v2.0.0'], {
        'v2.1.0': ['latest-linux.yml'],
        'v2.0.0': [ORCA_SERVER_SHA256SUMS_ASSET, 'latest-linux.yml']
      })

      const decision = await enforceRemoteServerUpdaterPolicy({
        method: 'updater.check',
        params: {},
        runtimeId: 'rt_1',
        getPolicyContext: () => ({
          emergencyFloor: null,
          memberChannel: null,
          getUpdateDelayDays: () => 0
        }),
        getHostStatus: async () =>
          makeStatus({
            appVersion: '2.0.0',
            hostPlatform: 'linux',
            desktopWindowStatus: 'blocked',
            remoteUpdateSupport: {
              installMode: 'supervised-headless-serve',
              automatic: true,
              reason: 'available',
              releaseArtifact: 'orcad-server'
            }
          })
      })

      expect(decision).toMatchObject({
        kind: 'respond',
        response: {
          ok: true,
          result: {
            status: {
              state: 'error',
              messageCode: 'releaseNotReady',
              userInitiated: true
            }
          }
        }
      })
      // Must not probe the host's current version or older tags when resolving remote targets.
      expect(probedUrls).toEqual([`${RELEASES}/download/v2.1.0/${ORCA_SERVER_SHA256SUMS_ASSET}`])

      // Local desktop publishing-window checks still opt in to current-version fallback.
      await expect(
        fetchNewerReleaseTagsWithReadiness('2.0.0', 1, {
          includePrerelease: false,
          includePublishingWindowFallback: true,
          probeManifestStatus: async (tag) => ({
            readiness: tag === 'v2.0.0' ? 'ready' : 'not-ready',
            daemonProtocolVersion: null
          })
        })
      ).resolves.toEqual({ tags: [], state: 'not-ready', lastGoodTag: 'v2.0.0' })
    })

    it('still offers an intermediate ready newer release when the newest tag lacks assets', async () => {
      serveFeedAndAssets(['v2.2.0', 'v2.1.0', 'v2.0.0'], {
        'v2.2.0': [],
        'v2.1.0': [ORCA_SERVER_SHA256SUMS_ASSET],
        'v2.0.0': [ORCA_SERVER_SHA256SUMS_ASSET]
      })

      const result = await resolveRemoteServerReleaseTarget(
        {
          currentVersion: '2.0.0',
          hostPlatform: 'linux',
          installMode: 'supervised-headless-serve',
          releaseArtifact: 'orcad-server',
          desktopWindowStatus: 'blocked'
        },
        {},
        { emergencyFloor: null, memberChannel: null, getUpdateDelayDays: () => 0 }
      )
      expect(result).toEqual({ kind: 'target', targetTag: 'v2.1.0', delayedUpdate: null })
    })

    it('probes Electron Linux manifests for supervised Linux Electron hosts even when server checksums are missing', async () => {
      const probedUrls = serveFeedAndAssets(['v2.2.0', 'v2.1.0', 'v2.0.0'], {
        'v2.2.0': ['latest-linux-arm64.yml'],
        'v2.1.0': ['latest-linux.yml'],
        'v2.0.0': [ORCA_SERVER_SHA256SUMS_ASSET, 'latest-linux.yml']
      })

      const decision = await enforceRemoteServerUpdaterPolicy({
        method: 'updater.check',
        params: {},
        runtimeId: 'rt_1',
        getPolicyContext: () => ({
          emergencyFloor: null,
          memberChannel: null,
          getUpdateDelayDays: () => 0
        }),
        getHostStatus: async () =>
          makeStatus({
            appVersion: '2.0.0',
            hostPlatform: 'linux',
            desktopWindowStatus: 'openable',
            remoteUpdateSupport: {
              installMode: 'supervised-headless-serve',
              automatic: true,
              reason: 'available',
              releaseArtifact: 'electron',
              hostArch: 'x64'
            }
          })
      })

      expect(decision).toEqual({
        kind: 'forward',
        params: { targetTag: 'v2.1.0' },
        validatedRuntimeId: 'rt_1'
      })
      expect(probedUrls).toEqual([
        `${RELEASES}/download/v2.2.0/latest-linux.yml`,
        `${RELEASES}/download/v2.1.0/latest-linux.yml`
      ])
    })

    it('reports releaseNotReady on /releases/latest fallback when Atom fails and newer asset returns 404', async () => {
      netFetchMock.mockResolvedValue(new Response('', { status: 503 }))
      netRequestMock.mockImplementation(({ url }: { url: string }) => {
        const request = Object.assign(new EventEmitter(), {
          abort: () => {},
          end: () => {
            queueMicrotask(() => {
              if (url === `${RELEASES}/latest`) {
                request.emit('redirect', 302, 'GET', `${RELEASES}/tag/v2.1.0`)
              } else {
                request.emit('response', { statusCode: 404 })
              }
            })
          }
        })
        return request
      })

      const decision = await enforceRemoteServerUpdaterPolicy({
        method: 'updater.check',
        params: {},
        runtimeId: 'rt_1',
        getPolicyContext: () => ({
          emergencyFloor: null,
          memberChannel: null,
          getUpdateDelayDays: () => 0
        }),
        getHostStatus: async () =>
          makeStatus({
            appVersion: '2.0.0',
            hostPlatform: 'darwin',
            remoteUpdateSupport: {
              installMode: 'interactive',
              automatic: true,
              reason: 'available',
              releaseArtifact: 'electron'
            }
          })
      })

      expect(decision).toMatchObject({
        kind: 'respond',
        response: {
          ok: true,
          result: {
            status: {
              state: 'error',
              messageCode: 'releaseNotReady',
              userInitiated: true
            }
          }
        }
      })
    })

    function createRemoteUpdaterHarness() {
      const setFeedURL = vi.fn()
      const checkForUpdates = vi.fn(async () => undefined)
      const autoUpdater = {
        setFeedURL,
        checkForUpdates,
        allowDowngrade: false,
        disableDifferentialDownload: false,
        allowPrerelease: false
      }
      class TestRemoteUpdater extends UpdaterSetup {
        channelOverride: 'rc' | null = null
        constructor() {
          super()
          this.autoUpdaterInitialized = true
          this.updateInstallMode = 'interactive'
          this.getReleaseChannelOverride = () => this.channelOverride
        }
        protected override getAutoUpdater() {
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tests feed pinning before electron-updater runs.
          return autoUpdater as unknown as ReturnType<UpdaterSetup['getAutoUpdater']>
        }
        protected override scheduleAutomaticUpdateCheck(): void {}
        override getRemoteServerUpdateSupport() {
          return {
            installMode: 'interactive' as const,
            automatic: true,
            reason: 'available' as const,
            releaseArtifact: 'electron' as const
          }
        }
        startInFlightLocalCheck(): void {
          this.currentStatus = { state: 'checking' }
        }
        finishInFlightCheck(): void {
          this.sendStatus({ state: 'not-available' })
        }
        finishPinnedAvailable(version: string): void {
          this.sendStatus({ state: 'available', version, changelog: null })
        }
      }
      return { updater: new TestRemoteUpdater(), autoUpdater, setFeedURL, checkForUpdates }
    }

    it('reports releaseNotReady on direct remote updater.check without targetTag when newer assets are missing', async () => {
      serveFeedAndAssets(['v2.1.0-rc.1', 'v2.0.0'], {
        'v2.1.0-rc.1': [],
        'v2.0.0': ['latest-mac.yml', 'latest.yml', 'latest-linux.yml', 'latest-linux-arm64.yml']
      })
      const { updater, setFeedURL, checkForUpdates } = createRemoteUpdaterHarness()
      updater.checkForRemoteServerUpdate('rt_1', { includePrerelease: true })
      await vi.waitFor(() => {
        expect(updater.getUpdateStatus()).toMatchObject({
          state: 'error',
          messageCode: 'releaseNotReady',
          userInitiated: true
        })
      })
      expect(setFeedURL).not.toHaveBeenCalled()
      expect(checkForUpdates).not.toHaveBeenCalled()
    })

    it('preserves a queued or in-flight policy-pinned targetTag when an unpinned remote check arrives', async () => {
      const tags = ['v2.2.0', 'v2.1.0', 'v2.0.0']
      const manifests = [
        'latest-mac.yml',
        'latest.yml',
        'latest-linux.yml',
        'latest-linux-arm64.yml'
      ]
      serveFeedAndAssets(
        tags,
        Object.fromEntries(tags.map((t) => [t, [...manifests, `Orca-${t}.zip`]]))
      )
      const { updater, autoUpdater, setFeedURL } = createRemoteUpdaterHarness()
      // A bare remote check behind an in-flight local check must not suppress the local result.
      updater.startInFlightLocalCheck()
      updater.checkForRemoteServerUpdate('rt_1', {})
      updater.finishInFlightCheck()
      expect(updater.getUpdateStatus()).toEqual({ state: 'not-available' })

      updater.startInFlightLocalCheck()
      updater.checkForRemoteServerUpdate('rt_1', { targetTag: 'v2.1.0' })
      // Unpinned checks arriving while v2.1.0 is queued must not overwrite targetTag or toggle prerelease.
      updater.checkForRemoteServerUpdate('rt_1', { includePrerelease: true })
      updater.finishInFlightCheck()

      await vi.waitFor(() => {
        expect(setFeedURL).toHaveBeenCalledTimes(1)
      })
      expect(setFeedURL).toHaveBeenCalledWith(
        expect.objectContaining({
          provider: 'generic',
          url: `${RELEASES}/download/v2.1.0`
        })
      )
      expect(autoUpdater.allowPrerelease).toBe(false)

      // Unpinned checks (explicit prerelease or bare check on an RC-channel host) during an in-flight pin must not swallow it.
      updater.checkForRemoteServerUpdate('rt_1', { includePrerelease: true })
      updater.channelOverride = 'rc'
      updater.checkForRemoteServerUpdate('rt_1', {})
      updater.finishPinnedAvailable('2.1.0')
      expect(updater.getUpdateStatus()).toMatchObject({ state: 'available', version: '2.1.0' })
      expect(autoUpdater.allowPrerelease).toBe(false)
      expect(setFeedURL).toHaveBeenCalledTimes(1)
    })
  })

  it('honors desktop memberChannel=rc for stable servers without an explicit prerelease option', async () => {
    let seenIncludePrerelease: boolean | undefined
    const result = await resolveRemoteServerReleaseTarget(
      { currentVersion: '2.0.0', hostPlatform: 'linux', installMode: 'interactive' },
      {},
      { emergencyFloor: null, memberChannel: 'rc', getUpdateDelayDays: () => 0 },
      {
        fetchReleaseTags: async (_cur, _max, opts) => {
          seenIncludePrerelease = opts?.includePrerelease
          return { tags: ['v2.1.0-rc.1'], state: 'ready' }
        }
      }
    )
    expect(seenIncludePrerelease).toBe(true)
    expect(result).toEqual({ kind: 'target', targetTag: 'v2.1.0-rc.1', delayedUpdate: null })
  })
})

describe('validatePinnedInstallPolicy', () => {
  const ctx = (
    teamPolicy?: RemoteServerPolicyContext['teamPolicy']
  ): RemoteServerPolicyContext => ({
    teamPolicy,
    emergencyFloor: null,
    memberChannel: null,
    getUpdateDelayDays: () => 0
  })

  it('blocks disableUpdates, missing expectedVersion under team policy, and channel/minimum violations', () => {
    expect(
      validatePinnedInstallPolicy('2.0.0', '2.1.0', ctx({ orgIds: ['o'], disableUpdates: true }))
    ).toBe('disabled')
    expect(
      validatePinnedInstallPolicy('2.0.0', undefined, ctx({ orgIds: ['o'], updateDelayDays: 7 }))
    ).toBe('policy-blocked')
    expect(
      validatePinnedInstallPolicy(
        '2.0.0',
        '2.1.0-rc.1',
        ctx({ orgIds: ['o'], updateChannel: 'stable' })
      )
    ).toBe('policy-blocked')
    expect(
      validatePinnedInstallPolicy('2.0.0', '2.0.5', ctx({ orgIds: ['o'], minimumVersion: '2.1.0' }))
    ).toBe('policy-blocked')
    expect(
      validatePinnedInstallPolicy(
        '2.0.0',
        '2.1.0-hourly.202612011200',
        ctx({ orgIds: ['o'], updateChannel: 'rc' })
      )
    ).toBe('policy-blocked')
    expect(
      validatePinnedInstallPolicy(
        '2.0.0',
        '2.1.0-adhoc.20261201120000',
        ctx({ orgIds: ['o'], updateChannel: 'rc' })
      )
    ).toBe('policy-blocked')
    expect(
      validatePinnedInstallPolicy(
        '2.0.0',
        '2.1.0-rc.1',
        ctx({ orgIds: ['o'], updateChannel: 'rc' })
      )
    ).toBe('allow')
    expect(
      validatePinnedInstallPolicy('2.0.0', '2.1.0', ctx({ orgIds: ['o'], minimumVersion: '2.1.0' }))
    ).toBe('allow')
    expect(
      validatePinnedInstallPolicy(
        '2.0.0',
        '2.1.0',
        ctx({ orgIds: ['o'], disableUpdates: true, minimumVersion: '2.1.0' })
      )
    ).toBe('allow')
    expect(
      validatePinnedInstallPolicy(
        '2.0.0',
        '2.0.5',
        ctx({ orgIds: ['o'], disableUpdates: true, minimumVersion: '2.1.0' })
      )
    ).toBe('policy-blocked')
    expect(
      validatePinnedInstallPolicy(
        '2.1.0',
        '2.2.0',
        ctx({ orgIds: ['o'], disableUpdates: true, minimumVersion: '2.1.0' })
      )
    ).toBe('disabled')
  })
})

describe('resolveHostPinnedRemoteTarget', () => {
  it('probes only the exact pinned manifest once even with a managed delay', async () => {
    const manifestProbes: string[] = []
    let ageProbeCalled = false
    const result = await resolveHostPinnedRemoteTarget({
      rawTag: 'v2.1.5',
      currentVersion: '2.0.0',
      variant: 'default',
      team: { orgIds: ['org'], updateDelayDays: 7 },
      includePrereleaseActive: false,
      memberChannel: null,
      getUpdateDelayDays: () => 0,
      isStillActive: () => true,
      fetchAgeTags: async (_cur, _max, opts) => {
        // Verify age lookup uses a no-op manifest probe rather than probing unrelated manifests.
        const probeResult = await opts?.probeManifestStatus?.('v2.1.4')
        ageProbeCalled = probeResult?.readiness === 'ready'
        return {
          tags: ['v2.1.5'],
          state: 'ready',
          releaseDelay: { heldRelease: null, isTagOldEnough: (tag) => tag === 'v2.1.5' }
        }
      },
      probeManifest: async (tag) => {
        manifestProbes.push(tag)
        return { readiness: 'ready', daemonProtocolVersion: null }
      }
    })
    expect(ageProbeCalled).toBe(true)
    expect(manifestProbes).toEqual(['v2.1.5'])
    expect(result.kind).toBe('ready')
  })

  it('starts zero manifest probes when the check attempt retires during age resolution', async () => {
    let active = true
    const probeManifest = vi.fn(async () => ({
      readiness: 'ready' as const,
      daemonProtocolVersion: null
    }))
    const result = await resolveHostPinnedRemoteTarget({
      rawTag: 'v2.1.5',
      currentVersion: '2.0.0',
      variant: 'default',
      team: { orgIds: ['org'], updateDelayDays: 7 },
      includePrereleaseActive: false,
      memberChannel: null,
      getUpdateDelayDays: () => 0,
      isStillActive: () => active,
      fetchAgeTags: async () => {
        active = false
        return {
          tags: ['v2.1.5'],
          state: 'ready',
          releaseDelay: { heldRelease: null, isTagOldEnough: () => true }
        }
      },
      probeManifest
    })
    expect(result).toEqual({ kind: 'not-available', delayedUpdate: null })
    expect(probeManifest).not.toHaveBeenCalled()
  })
})
