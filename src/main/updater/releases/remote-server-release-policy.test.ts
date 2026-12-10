import { EventEmitter } from 'node:events'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { describe, expect, it, vi } from 'vitest'

const { netRequestMock } = vi.hoisted(() => ({ netRequestMock: vi.fn() }))
vi.mock('electron', () => ({ net: { request: netRequestMock } }))
import {
  REMOTE_SERVER_UPDATE_CAPABILITY,
  REMOTE_SERVER_UPDATE_PINNED_CAPABILITY,
  type RemoteServerUpdateDistribution,
  type RemoteServerUpdateInstallMode
} from '../../../shared/remote-runtime/host-catalog/remote-server-update'
import type { RuntimeStatus } from '../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { enforceRemoteServerUpdaterPolicy } from '../../ipc/runtime-environments/connectivity/remote-server-updater-policy-gate'
import {
  applyClientUpdatePolicyToStatus,
  resolveRemoteServerReleaseTarget,
  validatePinnedInstallPolicy,
  type RemoteServerPolicyContext
} from './remote-server-release-policy'
import { resolveHostPinnedRemoteTarget } from './updater-pinned-remote-target'
import {
  ORCA_SERVER_SHA256SUMS_ASSET,
  probeRemoteServerTagReadiness,
  type RemoteServerReleaseTarget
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

  it('passes headless checksum requirement for supervised Linux orcad servers', async () => {
    let seenRequiredAsset: string | undefined
    const result = await resolveRemoteServerReleaseTarget(
      {
        currentVersion: '2.0.0',
        hostPlatform: 'linux',
        installMode: 'supervised-headless-serve'
      },
      {},
      { emergencyFloor: null, memberChannel: null, getUpdateDelayDays: () => 0 },
      {
        fetchReleaseTags: async (_cur, _max, opts) => {
          seenRequiredAsset = opts?.requiredAsset
          return { tags: ['v2.1.0'], state: 'ready' }
        }
      }
    )
    expect(seenRequiredAsset).toBe('orca-server-sha256sums.txt')
    expect(result).toEqual({ kind: 'target', targetTag: 'v2.1.0', delayedUpdate: null })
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
  it('rejects a not-ready lastGoodTag that is not newer than currentVersion', async () => {
    const policy = { emergencyFloor: null, memberChannel: null, getUpdateDelayDays: () => 0 }
    const target = {
      currentVersion: '2.0.0',
      hostPlatform: 'linux' as const,
      installMode: 'supervised-headless-serve' as const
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
      installMode: 'supervised-headless-serve' as const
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

describe('probeRemoteServerTagReadiness distribution table', () => {
  const captureProbedAssets = async (
    tag: string,
    target: RemoteServerReleaseTarget
  ): Promise<{ assets: string[]; readiness: 'ready' | 'not-ready' | 'unavailable' }> => {
    const assets: string[] = []
    netRequestMock.mockImplementation(({ url }: { url: string }) => {
      assets.push(decodeURIComponent(url.split('/').pop() ?? url))
      const req = Object.assign(new EventEmitter(), {
        abort: () => {},
        end: () => {
          queueMicrotask(() => {
            req.emit('redirect', 302, 'HEAD', `https://objects.githubusercontent.com/${tag}`)
          })
        }
      })
      return req
    })
    try {
      const result = await probeRemoteServerTagReadiness(tag, target)
      return { assets, readiness: result.readiness }
    } finally {
      netRequestMock.mockReset()
    }
  }

  const app = (arch: string): RemoteServerUpdateDistribution => ({ kind: 'app', arch })
  const srv = (arch: string): RemoteServerUpdateDistribution => ({ kind: 'server', arch })
  const badDist = { kind: 'unknown', arch: 'x64' } as unknown as RemoteServerUpdateDistribution
  const rows: [string, RemoteServerReleaseTarget, string[], 'ready' | 'not-ready'][] = [
    [
      'macOS app x64',
      { hostPlatform: 'darwin', installMode: 'interactive', distribution: app('x64') },
      ['latest-mac.yml'],
      'ready'
    ],
    [
      'macOS app arm64 supervised',
      {
        hostPlatform: 'darwin',
        installMode: 'supervised-headless-serve',
        distribution: app('arm64')
      },
      ['latest-mac.yml'],
      'ready'
    ],
    [
      'macOS app no report',
      { hostPlatform: 'darwin', installMode: 'interactive' },
      ['latest-mac.yml'],
      'ready'
    ],
    [
      'Windows app x64',
      { hostPlatform: 'win32', installMode: 'interactive', distribution: app('x64') },
      ['latest.yml'],
      'ready'
    ],
    [
      'Windows app arm64',
      { hostPlatform: 'win32', installMode: 'interactive', distribution: app('arm64') },
      ['latest-arm64.yml'],
      'ready'
    ],
    [
      'Windows app no report',
      { hostPlatform: 'win32', installMode: 'interactive' },
      ['latest.yml', 'latest-arm64.yml'],
      'ready'
    ],
    [
      'Linux AppImage x64',
      { hostPlatform: 'linux', installMode: 'interactive', distribution: app('x64') },
      ['latest-linux.yml'],
      'ready'
    ],
    [
      'Linux AppImage arm64',
      { hostPlatform: 'linux', installMode: 'interactive', distribution: app('arm64') },
      ['latest-linux-arm64.yml'],
      'ready'
    ],
    [
      'Linux AppImage no report',
      { hostPlatform: 'linux', installMode: 'interactive' },
      ['latest-linux.yml', 'latest-linux-arm64.yml'],
      'ready'
    ],
    [
      'Standalone orcad x64',
      { hostPlatform: 'linux', installMode: 'supervised-headless-serve', distribution: srv('x64') },
      [ORCA_SERVER_SHA256SUMS_ASSET],
      'ready'
    ],
    [
      'Standalone orcad arm64',
      {
        hostPlatform: 'linux',
        installMode: 'supervised-headless-serve',
        distribution: srv('arm64')
      },
      [ORCA_SERVER_SHA256SUMS_ASSET],
      'ready'
    ],
    [
      'Standalone orcad no report',
      { hostPlatform: 'linux', installMode: 'supervised-headless-serve' },
      [ORCA_SERVER_SHA256SUMS_ASSET],
      'ready'
    ],
    [
      'CPU with no build (Linux ARM32)',
      { hostPlatform: 'linux', installMode: 'interactive', distribution: app('arm') },
      [],
      'not-ready'
    ],
    [
      'System outside macOS/Windows/Linux',
      { hostPlatform: 'freebsd', installMode: 'interactive', distribution: app('x64') },
      [],
      'ready'
    ],
    [
      'Malformed/unknown distribution -> main',
      { hostPlatform: 'linux', installMode: 'interactive', distribution: badDist },
      ['latest-linux.yml', 'latest-linux-arm64.yml'],
      'ready'
    ]
  ]

  it('probes the exact published release asset(s) per host type', async () => {
    const verifyModuleUrl = pathToFileURL(
      resolve(
        process.cwd(),
        'config/scripts/release/publication/verify-release-required-assets.mjs'
      )
    ).href
    const { getRequiredReleaseAssetNames } = (await import(verifyModuleUrl)) as {
      getRequiredReleaseAssetNames: (tag: string) => string[]
    }
    const publishedAssets = new Set([
      ...getRequiredReleaseAssetNames('v2.1.0'),
      ORCA_SERVER_SHA256SUMS_ASSET
    ])

    for (const [index, [name, target, expectedAssets, expectedReadiness]] of rows.entries()) {
      const { assets, readiness } = await captureProbedAssets(`v2.1.${index}`, target)
      expect(assets, name).toEqual(expectedAssets)
      expect(readiness, name).toBe(expectedReadiness)
      for (const asset of assets) {
        expect(publishedAssets.has(asset), `${name}: ${asset}`).toBe(true)
      }
    }
  })

  it('uses server checksums when server kind advertises both update capabilities, and returns releaseNotReady for no-build CPUs only when a newer release exists', async () => {
    const policyContext: RemoteServerPolicyContext = {
      emergencyFloor: null,
      memberChannel: null,
      getUpdateDelayDays: () => 0
    }

    let serverRequiredAsset: string | undefined
    const serverProbed: string[] = []
    netRequestMock.mockImplementation(({ url }: { url: string }) => {
      serverProbed.push(decodeURIComponent(url.split('/').pop() ?? url))
      const req = Object.assign(new EventEmitter(), {
        abort: () => {},
        end: () => {
          queueMicrotask(() => {
            req.emit('redirect', 302, 'HEAD', 'https://objects.githubusercontent.com/v2.2.0')
          })
        }
      })
      return req
    })
    try {
      const serverDecision = await enforceRemoteServerUpdaterPolicy({
        method: 'updater.check',
        params: {},
        runtimeId: 'rt_server',
        getPolicyContext: () => policyContext,
        getHostStatus: async () =>
          makeStatus({
            runtimeId: 'rt_server',
            capabilities: [REMOTE_SERVER_UPDATE_CAPABILITY, REMOTE_SERVER_UPDATE_PINNED_CAPABILITY],
            remoteUpdateSupport: {
              installMode: 'interactive' as RemoteServerUpdateInstallMode,
              automatic: true,
              reason: 'available',
              distribution: { kind: 'server', arch: 'x64' }
            }
          }),
        deps: {
          fetchReleaseTags: async (_cur, _max, opts) => {
            serverRequiredAsset = opts?.requiredAsset
            const status = await opts?.probeManifestStatus?.('v2.2.0')
            return { tags: status?.readiness === 'ready' ? ['v2.2.0'] : [], state: 'ready' }
          }
        }
      })
      expect(serverRequiredAsset).toBe(ORCA_SERVER_SHA256SUMS_ASSET)
      expect(serverProbed).toEqual([ORCA_SERVER_SHA256SUMS_ASSET])
      expect(serverDecision).toEqual({
        kind: 'forward',
        params: { targetTag: 'v2.2.0' },
        validatedRuntimeId: 'rt_server'
      })
    } finally {
      netRequestMock.mockReset()
    }

    const armHostStatus = makeStatus({
      runtimeId: 'rt_arm',
      hostPlatform: 'linux',
      remoteUpdateSupport: {
        installMode: 'interactive',
        automatic: true,
        reason: 'available',
        distribution: { kind: 'app', arch: 'arm' }
      }
    })
    const newerDecision = await enforceRemoteServerUpdaterPolicy({
      method: 'updater.check',
      params: {},
      runtimeId: 'rt_arm',
      getPolicyContext: () => policyContext,
      getHostStatus: async () => armHostStatus,
      deps: {
        fetchReleaseTags: async (_cur, _max, opts) => {
          const status = await opts?.probeManifestStatus?.('v2.2.0')
          return {
            tags: [],
            state: status?.readiness === 'not-ready' ? 'not-ready' : 'ready'
          }
        }
      }
    })
    expect(netRequestMock).not.toHaveBeenCalled()
    expect(newerDecision.kind).toBe('respond')
    if (newerDecision.kind === 'respond' && newerDecision.response.ok) {
      const snapshot = newerDecision.response.result as {
        status: { state: string; messageCode?: string }
      }
      expect(snapshot.status.state).toBe('error')
      expect(snapshot.status.messageCode).toBe('releaseNotReady')
    }

    const currentDecision = await enforceRemoteServerUpdaterPolicy({
      method: 'updater.check',
      params: {},
      runtimeId: 'rt_arm',
      getPolicyContext: () => policyContext,
      getHostStatus: async () => armHostStatus,
      deps: {
        fetchReleaseTags: async () => ({
          tags: [],
          state: 'no-newer',
          hadChannelCandidates: true
        })
      }
    })
    expect(netRequestMock).not.toHaveBeenCalled()
    expect(currentDecision.kind).toBe('respond')
    if (currentDecision.kind === 'respond' && currentDecision.response.ok) {
      const snapshot = currentDecision.response.result as { status: { state: string } }
      expect(snapshot.status.state).toBe('not-available')
    }
  })
})
