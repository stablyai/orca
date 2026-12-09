import { EventEmitter } from 'node:events'
import { describe, expect, it, vi } from 'vitest'

const { netFetchMock, netRequestMock } = vi.hoisted(() => ({
  netFetchMock: vi.fn(),
  netRequestMock: vi.fn()
}))
vi.mock('electron', () => ({ net: { fetch: netFetchMock, request: netRequestMock } }))
vi.mock('./updater-release-api-token', () => ({
  resolveReleaseApiToken: async () => null,
  rejectReleaseApiToken: () => {}
}))
import {
  REMOTE_SERVER_UPDATE_CAPABILITY,
  REMOTE_SERVER_UPDATE_PINNED_CAPABILITY
} from '../../../shared/remote-runtime/host-catalog/remote-server-update'
import type { RuntimeStatus } from '../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { enforceRemoteServerUpdaterPolicy } from '../../ipc/runtime-environments/connectivity/remote-server-updater-policy-gate'
import {
  applyClientUpdatePolicyToStatus,
  resolveRemoteServerReleaseTarget,
  validatePinnedInstallPolicy,
  type RemoteServerPolicyContext
} from './remote-server-release-policy'
import {
  isPinnedInstallAllowedByDelay,
  resolveHostPinnedRemoteTarget
} from './updater-pinned-remote-target'
import {
  getRemoteServerReleaseAssets,
  probeRemoteServerTagReadiness,
  type RemoteServerReleaseKind
} from './updater-release-readiness'
import { listMainRepoReleaseBuildsUntil } from './updater-release-builds'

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
      { currentVersion: '2.0.0', hostPlatform: 'linux' },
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
      { currentVersion: '2.0.0', hostPlatform: 'win32' },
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
      { currentVersion: '2.0.0', hostPlatform: 'linux' },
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
      { currentVersion: '2.0.0', hostPlatform: 'linux' },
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
      { currentVersion: '2.0.0', hostPlatform: 'linux' },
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
      { currentVersion: '2.1.0', hostPlatform: 'linux' },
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

  it('maps (kind, platform, arch) to exact release assets, keeps archless hosts unchanged, and returns null for unpublished targets', () => {
    const cases: [
      RemoteServerReleaseKind,
      NodeJS.Platform | undefined,
      string | undefined,
      string[] | null
    ][] = [
      // Electron app hosts with known arch
      ['app', 'darwin', 'arm64', ['latest-mac.yml']],
      ['app', 'darwin', 'x64', ['latest-mac.yml']],
      ['app', 'win32', 'x64', ['latest.yml']],
      ['app', 'win32', 'arm64', ['latest-arm64.yml']],
      ['app', 'linux', 'x64', ['latest-linux.yml']],
      ['app', 'linux', 'arm64', ['latest-linux-arm64.yml']],
      // Standalone server hosts
      ['server', 'linux', 'x64', ['orca-server-linux-x64.tar.gz']],
      ['server', 'linux', 'arm64', ['orca-server-linux-arm64.tar.gz']],
      ['server', 'darwin', 'arm64', null],
      ['server', 'win32', 'x64', null],
      // Unsupported architectures and platforms
      ['app', 'linux', 'arm', null],
      ['app', 'linux', 'ppc64', null],
      ['server', 'linux', 'arm', null],
      ['app', 'win32', 'ia32', null],
      ['app', 'darwin', 'ia32', null],
      ['app', 'freebsd', 'x64', null],
      // Older hosts that omit hostArch keep today's union behavior
      ['app', 'linux', undefined, ['latest-linux.yml', 'latest-linux-arm64.yml']],
      ['app', 'win32', undefined, ['latest.yml', 'latest-arm64.yml']],
      ['app', 'darwin', undefined, ['latest-mac.yml']],
      ['server', 'linux', undefined, ['orca-server-sha256sums.txt']],
      ['app', undefined, undefined, []]
    ]
    for (const [kind, platform, arch, expected] of cases) {
      expect(
        getRemoteServerReleaseAssets(kind, platform, arch),
        `${kind}:${platform}:${arch}`
      ).toEqual(expected)
    }
  })

  it('probes only the exact release asset URL for the host kind and architecture', async () => {
    const probedUrls: string[] = []
    netRequestMock.mockImplementation((opts: { url: string }) => {
      probedUrls.push(opts.url)
      const req = Object.assign(new EventEmitter(), {
        abort: () => {},
        end: () => {
          queueMicrotask(() => req.emit('redirect', 302, 'HEAD', 'https://cdn.example/asset'))
        }
      })
      return req
    })
    try {
      await expect(
        probeRemoteServerTagReadiness('v2.9.1', {
          hostPlatform: 'linux',
          hostArch: 'arm64',
          hostKind: 'app'
        })
      ).resolves.toEqual({ readiness: 'ready', daemonProtocolVersion: null })
      await expect(
        probeRemoteServerTagReadiness('v2.9.2', {
          hostPlatform: 'linux',
          hostArch: 'x64',
          hostKind: 'server'
        })
      ).resolves.toEqual({ readiness: 'ready', daemonProtocolVersion: null })
      await expect(
        probeRemoteServerTagReadiness('v2.9.3', {
          hostPlatform: 'linux',
          hostKind: 'app'
        })
      ).resolves.toEqual({ readiness: 'ready', daemonProtocolVersion: null })
      expect(probedUrls).toEqual([
        'https://github.com/stablyai/orca/releases/download/v2.9.1/latest-linux-arm64.yml',
        'https://github.com/stablyai/orca/releases/download/v2.9.2/orca-server-linux-x64.tar.gz',
        'https://github.com/stablyai/orca/releases/download/v2.9.3/latest-linux.yml',
        'https://github.com/stablyai/orca/releases/download/v2.9.3/latest-linux-arm64.yml'
      ])
    } finally {
      netRequestMock.mockReset()
    }
  })

  it('passes exact asset and arch for app and server hosts, skips fetch on unsupported arch, and keeps archless hosts unchanged', async () => {
    const policy = { emergencyFloor: null, memberChannel: null, getUpdateDelayDays: () => 0 }

    let seenServerOpts: { requiredAsset?: string | readonly string[]; arch?: string } | undefined
    const serverResult = await resolveRemoteServerReleaseTarget(
      { currentVersion: '2.0.0', hostPlatform: 'linux', hostArch: 'x64', hostKind: 'server' },
      {},
      policy,
      {
        fetchReleaseTags: async (_cur, _max, opts) => {
          seenServerOpts = { requiredAsset: opts?.requiredAsset, arch: opts?.arch }
          return { tags: ['v2.1.0'], state: 'ready' }
        }
      }
    )
    expect(seenServerOpts).toEqual({ requiredAsset: 'orca-server-linux-x64.tar.gz', arch: 'x64' })
    expect(serverResult).toEqual({ kind: 'target', targetTag: 'v2.1.0', delayedUpdate: null })

    let seenAppOpts: { requiredAsset?: string | readonly string[]; arch?: string } | undefined
    const appResult = await resolveRemoteServerReleaseTarget(
      { currentVersion: '2.0.0', hostPlatform: 'linux', hostArch: 'arm64', hostKind: 'app' },
      {},
      policy,
      {
        fetchReleaseTags: async (_cur, _max, opts) => {
          seenAppOpts = { requiredAsset: opts?.requiredAsset, arch: opts?.arch }
          return { tags: ['v2.1.0'], state: 'ready' }
        }
      }
    )
    expect(seenAppOpts).toEqual({ requiredAsset: 'latest-linux-arm64.yml', arch: 'arm64' })
    expect(appResult).toEqual({ kind: 'target', targetTag: 'v2.1.0', delayedUpdate: null })

    let seenArchlessOpts: { requiredAsset?: string | readonly string[]; arch?: string } | undefined
    await resolveRemoteServerReleaseTarget(
      { currentVersion: '2.0.0', hostPlatform: 'linux', hostKind: 'app' },
      {},
      policy,
      {
        fetchReleaseTags: async (_cur, _max, opts) => {
          seenArchlessOpts = { requiredAsset: opts?.requiredAsset, arch: opts?.arch }
          return { tags: ['v2.1.0'], state: 'ready' }
        }
      }
    )
    expect(seenArchlessOpts).toEqual({
      requiredAsset: ['latest-linux.yml', 'latest-linux-arm64.yml'],
      arch: undefined
    })

    // Legacy archless Windows hosts retain arm64-only releases during REST history fallback.
    let seenArchlessWinAsset: string | readonly string[] | undefined
    await resolveRemoteServerReleaseTarget(
      { currentVersion: '2.0.0', hostPlatform: 'win32', hostKind: 'app' },
      {},
      policy,
      {
        fetchReleaseTags: async (_cur, _max, opts) => {
          seenArchlessWinAsset = opts?.requiredAsset
          return { tags: ['v2.1.0'], state: 'ready' }
        }
      }
    )
    expect(seenArchlessWinAsset).toEqual(['latest.yml', 'latest-arm64.yml'])
    netFetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify([
          {
            tag_name: 'v2.1.0',
            published_at: new Date(NOW - 10 * DAY_MS).toISOString(),
            assets: [{ name: 'latest-arm64.yml' }]
          }
        ]),
        { status: 200, headers: { 'content-type': 'application/json' } }
      )
    )
    const legacyWinRestBuilds = await listMainRepoReleaseBuildsUntil(
      (builds) => builds.length > 0,
      'win32',
      undefined,
      { requiredAsset: seenArchlessWinAsset }
    )
    expect(legacyWinRestBuilds.map((build) => build.tag)).toEqual(['v2.1.0'])

    const fetchReleaseTags = vi.fn(async () => ({ tags: ['v2.1.0'], state: 'ready' as const }))
    const fetchLatestStableTag = vi.fn(async () => ({ tag: 'v2.1.0' }))
    const unsupported = await resolveRemoteServerReleaseTarget(
      { currentVersion: '2.0.0', hostPlatform: 'linux', hostArch: 'arm', hostKind: 'app' },
      {},
      policy,
      { fetchReleaseTags, fetchLatestStableTag }
    )
    expect(unsupported).toEqual({ kind: 'not-available', delayedUpdate: null })
    expect(fetchReleaseTags).not.toHaveBeenCalled()
    expect(fetchLatestStableTag).not.toHaveBeenCalled()

    const delayBlocked = await isPinnedInstallAllowedByDelay({
      currentVersion: '2.0.0',
      expectedVersion: '2.1.0',
      hostPlatform: 'linux',
      hostArch: 'arm',
      hostKind: 'app',
      team: { orgIds: ['org'], updateDelayDays: 7 },
      memberChannel: null,
      getUpdateDelayDays: () => 0,
      fetchReleaseTags
    })
    expect(delayBlocked).toBe(false)
    expect(fetchReleaseTags).not.toHaveBeenCalled()
  })

  it('derives hostKind from updater.remote-control.v1 in the policy gate and reports no update for a system and CPU without a release asset', async () => {
    const policy = () => ({
      emergencyFloor: null,
      memberChannel: null,
      getUpdateDelayDays: () => 0
    })

    const seenTargets: {
      currentVersion: string
      hostPlatform?: NodeJS.Platform
      hostArch?: string
      hostKind?: RemoteServerReleaseKind
    }[] = []
    await enforceRemoteServerUpdaterPolicy({
      method: 'updater.check',
      params: {},
      runtimeId: 'rt_1',
      getPolicyContext: policy,
      getHostStatus: async () =>
        makeStatus({
          hostPlatform: 'linux',
          hostArch: 'x64',
          capabilities: [REMOTE_SERVER_UPDATE_CAPABILITY, REMOTE_SERVER_UPDATE_PINNED_CAPABILITY]
        }),
      resolveTarget: async (target) => {
        seenTargets.push(target)
        return { kind: 'target', targetTag: 'v2.1.0', delayedUpdate: null }
      }
    })
    await enforceRemoteServerUpdaterPolicy({
      method: 'updater.check',
      params: {},
      runtimeId: 'rt_1',
      getPolicyContext: policy,
      getHostStatus: async () =>
        makeStatus({
          hostPlatform: 'linux',
          hostArch: 'arm64',
          capabilities: [REMOTE_SERVER_UPDATE_PINNED_CAPABILITY]
        }),
      resolveTarget: async (target) => {
        seenTargets.push(target)
        return { kind: 'target', targetTag: 'v2.1.0', delayedUpdate: null }
      }
    })
    expect(seenTargets).toEqual([
      { currentVersion: '2.0.0', hostPlatform: 'linux', hostArch: 'x64', hostKind: 'app' },
      { currentVersion: '2.0.0', hostPlatform: 'linux', hostArch: 'arm64', hostKind: 'server' }
    ])

    const unsupported = await enforceRemoteServerUpdaterPolicy({
      method: 'updater.check',
      params: {},
      runtimeId: 'rt_1',
      getPolicyContext: policy,
      getHostStatus: async () => makeStatus({ hostPlatform: 'linux', hostArch: 'armv7l' })
    })
    expect(unsupported).toMatchObject({
      kind: 'respond',
      response: { ok: true, result: { status: { state: 'not-available', userInitiated: true } } }
    })

    // While a release asset for this server is still uploading, report up to date; offer it once published.
    let assetReady = false
    const uploadingCheck = () =>
      enforceRemoteServerUpdaterPolicy({
        method: 'updater.check',
        params: {},
        runtimeId: 'rt_1',
        getPolicyContext: policy,
        getHostStatus: async () => makeStatus({ hostPlatform: 'linux', hostArch: 'arm64' }),
        deps: {
          fetchReleaseTags: async () =>
            assetReady
              ? { tags: ['v2.1.0'], state: 'ready' as const }
              : { tags: [], state: 'not-ready' as const }
        }
      })
    expect(await uploadingCheck()).toMatchObject({
      kind: 'respond',
      response: { ok: true, result: { status: { state: 'not-available', userInitiated: true } } }
    })
    assetReady = true
    expect(await uploadingCheck()).toEqual({
      kind: 'forward',
      params: { targetTag: 'v2.1.0' },
      validatedRuntimeId: 'rt_1'
    })
  })

  it('honors desktop memberChannel=rc for stable servers without an explicit prerelease option', async () => {
    let seenIncludePrerelease: boolean | undefined
    const result = await resolveRemoteServerReleaseTarget(
      { currentVersion: '2.0.0', hostPlatform: 'linux' },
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
  it('rejects a not-ready lastGoodTag that is not newer than currentVersion', async () => {
    const policy = { emergencyFloor: null, memberChannel: null, getUpdateDelayDays: () => 0 }
    const target = {
      currentVersion: '2.0.0',
      hostPlatform: 'linux' as const,
      hostKind: 'server' as const
    }

    for (const lastGoodTag of ['v2.0.0', 'v1.9.0']) {
      const result = await resolveRemoteServerReleaseTarget(target, {}, policy, {
        fetchReleaseTags: async () => ({ tags: [], state: 'not-ready', lastGoodTag })
      })
      expect(result).toEqual({ kind: 'not-ready' })
    }

    const newer = await resolveRemoteServerReleaseTarget(target, {}, policy, {
      fetchReleaseTags: async () => ({ tags: [], state: 'not-ready', lastGoodTag: 'v2.1.0' })
    })
    expect(newer).toEqual({ kind: 'target', targetTag: 'v2.1.0', delayedUpdate: null })
  })

  it('surfaces not-ready from /releases/latest fallback only for a strictly newer missing asset', async () => {
    const policy = { emergencyFloor: null, memberChannel: null, getUpdateDelayDays: () => 0 }
    const target = {
      currentVersion: '2.0.0',
      hostPlatform: 'linux' as const,
      hostKind: 'server' as const
    }
    const stubLatestRedirect = (tag: string): void => {
      netRequestMock.mockImplementationOnce(() => {
        const req = Object.assign(new EventEmitter(), {
          abort: () => {},
          end: () => {
            queueMicrotask(() => {
              req.emit(
                'redirect',
                302,
                'HEAD',
                `https://github.com/stablyai/orca/releases/tag/${tag}`
              )
            })
          }
        })
        return req
      })
    }

    stubLatestRedirect('v2.1.0')
    await expect(
      resolveRemoteServerReleaseTarget(target, {}, policy, {
        fetchReleaseTags: async () => ({
          tags: [],
          state: 'unavailable',
          unavailableReason: 'feed'
        }),
        probeTagReadiness: async () => ({ readiness: 'not-ready', daemonProtocolVersion: null })
      })
    ).resolves.toEqual({ kind: 'not-ready' })

    stubLatestRedirect('v2.0.0')
    await expect(
      resolveRemoteServerReleaseTarget(target, {}, policy, {
        fetchReleaseTags: async () => ({
          tags: [],
          state: 'unavailable',
          unavailableReason: 'feed'
        }),
        probeTagReadiness: async () => ({ readiness: 'not-ready', daemonProtocolVersion: null })
      })
    ).resolves.toEqual({ kind: 'unavailable' })

    stubLatestRedirect('v2.1.0')
    await expect(
      resolveRemoteServerReleaseTarget(target, {}, policy, {
        fetchReleaseTags: async () => ({
          tags: [],
          state: 'unavailable',
          unavailableReason: 'feed'
        }),
        probeTagReadiness: async () => ({ readiness: 'unavailable', daemonProtocolVersion: null })
      })
    ).resolves.toEqual({ kind: 'unavailable' })

    const delayedPolicy = {
      teamPolicy: { orgIds: ['org'], updateDelayDays: 7 },
      emergencyFloor: null,
      memberChannel: null,
      getUpdateDelayDays: () => 0
    }
    const delayedNoCandidates = async () => ({
      tags: [],
      state: 'no-newer' as const,
      hadChannelCandidates: false,
      releaseDelay: {
        heldRelease: null,
        isTagOldEnough: (tag: string) => tag === 'v2.0.5'
      }
    })

    stubLatestRedirect('v2.1.0')
    await expect(
      resolveRemoteServerReleaseTarget(target, {}, delayedPolicy, {
        fetchReleaseTags: delayedNoCandidates,
        probeTagReadiness: async () => ({ readiness: 'not-ready', daemonProtocolVersion: null })
      })
    ).resolves.toEqual({ kind: 'not-available', delayedUpdate: null })

    stubLatestRedirect('v2.0.5')
    await expect(
      resolveRemoteServerReleaseTarget(target, {}, delayedPolicy, {
        fetchReleaseTags: delayedNoCandidates,
        probeTagReadiness: async () => ({ readiness: 'not-ready', daemonProtocolVersion: null })
      })
    ).resolves.toEqual({ kind: 'not-ready' })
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
