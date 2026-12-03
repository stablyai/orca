import { describe, expect, it, vi } from 'vitest'
import {
  REMOTE_SERVER_UPDATE_CAPABILITY,
  REMOTE_SERVER_UPDATE_PINNED_CAPABILITY
} from '../../../shared/remote-runtime/host-catalog/remote-server-update'
import type { RuntimeStatus } from '../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import {
  gateStatusResponseWithClientPolicy,
  readDesktopRemoteServerPolicyContext,
  rewriteStatusResultWithClientPolicy,
  rewriteUpdaterStatusResultWithClientPolicy
} from './remote-server-release-policy'
import type * as UpdaterReleaseBuildsModule from './updater-release-builds'
import type * as UpdaterReleaseReadinessModule from './updater-release-readiness'

const {
  DAY_MS,
  NOW,
  listMainRepoReleaseBuildsUntilMock,
  getRuntimeEnvironmentStatusSnapshotMock,
  getRuntimeEnvironmentStatusSnapshotsMock
} = vi.hoisted(() => {
  const dayMs = 24 * 60 * 60 * 1000
  const now = Date.UTC(2026, 11, 1)
  return {
    DAY_MS: dayMs,
    NOW: now,
    listMainRepoReleaseBuildsUntilMock: vi.fn(async () => [
      { tag: 'v2.2.0', version: '2.2.0', publishedAt: new Date(now - dayMs).toISOString() },
      { tag: 'v2.1.0', version: '2.1.0', publishedAt: new Date(now - 10 * dayMs).toISOString() }
    ]),
    getRuntimeEnvironmentStatusSnapshotMock: vi.fn((environmentId: string) => ({
      environmentId,
      pairingRevision: 1,
      verification: 'verified',
      transport: 'ready',
      status: {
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
        capabilities: ['remote-server-update.v1', 'updater.pinned-version.v1'],
        remoteUpdateSupport: {
          installMode: 'interactive',
          automatic: true,
          reason: 'available'
        }
      }
    })),
    getRuntimeEnvironmentStatusSnapshotsMock: vi.fn(() => {
      throw new Error('must not scan all status snapshots')
    })
  }
})

vi.mock('../../orca-profiles/cloud-auth/active-team-capabilities', () => ({
  getActiveTeamCapabilities: () => ({
    teamPolicy: { orgIds: ['org'], updateDelayDays: 7 }
  })
}))

vi.mock('./updater-release-feed-fetch', () => ({
  fetchReleaseFeedTags: vi.fn(async () => [
    { tag: 'v2.2.0', version: '2.2.0', releasedAt: NOW - DAY_MS }
  ])
}))
vi.mock('./updater-release-readiness', async () => {
  const actual = await vi.importActual<typeof UpdaterReleaseReadinessModule>(
    './updater-release-readiness'
  )
  return {
    ...actual,
    getPlatformManifestStatus: vi.fn(async () => ({
      readiness: 'ready' as const,
      daemonProtocolVersion: null
    }))
  }
})

vi.mock('./updater-release-builds', async () => {
  const actual = await vi.importActual<typeof UpdaterReleaseBuildsModule>(
    './updater-release-builds'
  )
  return {
    ...actual,
    listMainRepoReleaseBuildsUntil: listMainRepoReleaseBuildsUntilMock
  }
})

vi.mock(
  '../../ipc/runtime-environments/connections/runtime-environment-request-connections',
  () => ({
    getRuntimeEnvironmentStatusSnapshot: getRuntimeEnvironmentStatusSnapshotMock,
    getRuntimeEnvironmentStatusSnapshots: getRuntimeEnvironmentStatusSnapshotsMock
  })
)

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

describe('remote-server-release-policy perf contracts', () => {
  it('never calls getUI() on status reads or narrow releaseChannelOverride policy reads', () => {
    const getUI = vi.fn(() => {
      throw new Error('getUI() must not run on remote status or narrow policy reads')
    })
    const getReleaseChannelOverride = vi.fn(() => 'rc' as const)
    const reader = {
      getSettings: () => ({ updateDelayDays: 7 }),
      getReleaseChannelOverride,
      getUI
    }

    const olderStatus = makeStatus({ capabilities: [REMOTE_SERVER_UPDATE_CAPABILITY] })
    for (let i = 0; i < 100; i += 1) {
      const gated = gateStatusResponseWithClientPolicy({
        id: 'status.get',
        ok: true,
        result: olderStatus,
        _meta: { runtimeId: olderStatus.runtimeId }
      })
      expect(gated.ok && gated.result.remoteUpdateSupport?.automatic).toBe(false)
      const raw: Record<string, unknown> = { ...olderStatus }
      expect(rewriteStatusResultWithClientPolicy(raw)).toBe(true)
    }

    const olderUpdaterStatus: Record<string, unknown> = {
      appVersion: '2.0.0',
      runtimeId: 'rt_1',
      support: { installMode: 'interactive', automatic: true, reason: 'available' },
      status: { state: 'idle' }
    }
    expect(rewriteUpdaterStatusResultWithClientPolicy(olderUpdaterStatus)).toBe(true)
    expect(olderUpdaterStatus.support).toEqual({
      installMode: 'interactive',
      automatic: false,
      reason: 'pinned-update-unsupported'
    })
    const pinnedUpdaterStatus: Record<string, unknown> = {
      appVersion: '2.0.0',
      runtimeId: 'rt_1',
      support: { installMode: 'interactive', automatic: true, reason: 'available' },
      status: { state: 'idle' },
      pinnedVersionSupported: true
    }
    expect(rewriteUpdaterStatusResultWithClientPolicy(pinnedUpdaterStatus)).toBe(false)

    const ctx = readDesktopRemoteServerPolicyContext(reader)
    expect(ctx.memberChannel).toBe('rc')
    expect(getReleaseChannelOverride).toHaveBeenCalledTimes(1)
    expect(getUI).not.toHaveBeenCalled()
  })

  it('caches REST older-release lookups per (platform, arch, requiredAsset) across repeated checks', async () => {
    listMainRepoReleaseBuildsUntilMock.mockClear()
    const { fetchNewerReleaseTagsWithReadiness } = await import('./updater-prerelease-feed')
    const probe = async () => ({ readiness: 'ready' as const, daemonProtocolVersion: null })

    for (let i = 0; i < 20; i += 1) {
      const res = await fetchNewerReleaseTagsWithReadiness('2.0.0', 1, {
        includePrerelease: false,
        minReleaseAgeMs: 7 * DAY_MS,
        now: NOW,
        platform: 'linux',
        probeManifestStatus: probe,
        skipDaemonProtocolHold: true
      })
      expect(res.tags).toEqual(['v2.1.0'])
    }
    expect(listMainRepoReleaseBuildsUntilMock).toHaveBeenCalledTimes(1)

    for (let i = 0; i < 20; i += 1) {
      const res = await fetchNewerReleaseTagsWithReadiness('2.0.0', 1, {
        includePrerelease: false,
        minReleaseAgeMs: 7 * DAY_MS,
        now: NOW,
        platform: 'linux',
        requiredAsset: 'orca-server-sha256sums.txt',
        probeManifestStatus: probe,
        skipDaemonProtocolHold: true
      })
      expect(res.tags).toEqual(['v2.1.0'])
    }
    // Distinct target key (requiredAsset) misses once, then hits cache for all remaining calls.
    expect(listMainRepoReleaseBuildsUntilMock).toHaveBeenCalledTimes(2)

    // Concurrent cold checks for a fresh target key coalesce into a single REST history walk.
    const coldResults = await Promise.all(
      Array.from({ length: 20 }, () =>
        fetchNewerReleaseTagsWithReadiness('2.0.0', 1, {
          includePrerelease: false,
          minReleaseAgeMs: 7 * DAY_MS,
          now: NOW,
          platform: 'win32',
          probeManifestStatus: probe,
          skipDaemonProtocolHold: true
        })
      )
    )
    expect(coldResults.every((res) => res.tags[0] === 'v2.1.0')).toBe(true)
    expect(listMainRepoReleaseBuildsUntilMock).toHaveBeenCalledTimes(3)

    // Concurrent failed cold walks coalesce into 1 attempt rather than fanning out per caller.
    listMainRepoReleaseBuildsUntilMock.mockRejectedValueOnce(new Error('rate limited'))
    const failedResults = await Promise.all(
      Array.from({ length: 20 }, () =>
        fetchNewerReleaseTagsWithReadiness('2.0.0', 1, {
          includePrerelease: false,
          minReleaseAgeMs: 7 * DAY_MS,
          now: NOW,
          platform: 'freebsd',
          probeManifestStatus: probe,
          skipDaemonProtocolHold: true
        })
      )
    )
    expect(failedResults.every((res) => res.tags.length === 0)).toBe(true)
    expect(listMainRepoReleaseBuildsUntilMock).toHaveBeenCalledTimes(4)
  })

  it('uses O(1) keyed verified snapshot lookup for download instead of scanning all paired hosts', async () => {
    getRuntimeEnvironmentStatusSnapshotMock.mockClear()
    getRuntimeEnvironmentStatusSnapshotsMock.mockClear()
    const { dispatchRemoteServerUpdaterPolicy } =
      await import('../../ipc/runtime-environments/connectivity/remote-server-updater-policy-gate')

    for (let i = 0; i < 10; i += 1) {
      const decision = await dispatchRemoteServerUpdaterPolicy({
        userDataPath: '/tmp/test',
        environmentId: `env_${i}`,
        runtimeId: 'rt_1',
        expectedPairingRevision: 1,
        method: 'updater.download',
        params: undefined,
        settingsReader: null
      })
      expect(decision).toEqual({ kind: 'forward', params: undefined, validatedRuntimeId: 'rt_1' })
    }
    expect(getRuntimeEnvironmentStatusSnapshotMock).toHaveBeenCalledTimes(10)
    expect(getRuntimeEnvironmentStatusSnapshotsMock).not.toHaveBeenCalled()
  })
})
