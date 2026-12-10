import { EventEmitter } from 'node:events'
import { describe, expect, it, vi } from 'vitest'

const { netRequestMock, netFetchMock } = vi.hoisted(() => ({
  netRequestMock: vi.fn(),
  netFetchMock: vi.fn()
}))
vi.mock('electron', () => ({ net: { request: netRequestMock, fetch: netFetchMock } }))
vi.mock('./updater-release-api-token', () => ({
  resolveReleaseApiToken: async () => null,
  rejectReleaseApiToken: () => {}
}))
import {
  REMOTE_SERVER_UPDATE_CAPABILITY,
  REMOTE_SERVER_UPDATE_PINNED_CAPABILITY
} from '../../../shared/remote-runtime/host-catalog/remote-server-update'
import type { RuntimeStatus } from '../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import {
  applyClientUpdatePolicyToStatus,
  resolveRemoteServerReleaseTarget,
  validatePinnedInstallPolicy,
  type RemoteServerPolicyContext
} from './remote-server-release-policy'
import { enforceRemoteServerUpdaterPolicy } from '../../ipc/runtime-environments/connectivity/remote-server-updater-policy-gate'
import { resolveHostPinnedRemoteTarget } from './updater-pinned-remote-target'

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

  it('returns unavailable when REST history fails under a floor or unsettled delay instead of not-available', async () => {
    const atomFeed = (tag: string, updatedIso: string) =>
      new Response(
        `<feed><entry><link href="https://github.com/stablyai/orca/releases/tag/${tag}"/><updated>${updatedIso}</updated></entry></feed>`,
        { status: 200 }
      )
    const stubRest503 = (tag: string, updatedIso: string): void => {
      netFetchMock.mockImplementation(async (url: string) =>
        url.endsWith('/releases.atom')
          ? atomFeed(tag, updatedIso)
          : new Response('', { status: 503 })
      )
    }

    // 1. Server below emergency floor with only an older RC in Atom and REST returning 503.
    stubRest503('v2.0.0-rc.1', new Date(NOW - DAY_MS).toISOString())
    await expect(
      resolveRemoteServerReleaseTarget(
        { currentVersion: '2.0.0', hostPlatform: 'linux', installMode: 'interactive' },
        {},
        {
          teamPolicy: { orgIds: ['org'] },
          emergencyFloor: '2.0.1',
          memberChannel: null,
          getUpdateDelayDays: () => 0
        },
        { now: () => NOW }
      )
    ).resolves.toEqual({ kind: 'unavailable' })

    // 2. Unsettled 7-day delay with only a 1-day-old release in Atom and REST returning 503.
    stubRest503('v2.2.0', new Date(NOW - DAY_MS).toISOString())
    await expect(
      resolveRemoteServerReleaseTarget(
        { currentVersion: '2.0.0', hostPlatform: 'linux', installMode: 'interactive' },
        {},
        {
          teamPolicy: { orgIds: ['org'], updateDelayDays: 7 },
          emergencyFloor: null,
          memberChannel: null,
          getUpdateDelayDays: () => 0
        },
        { now: () => NOW }
      )
    ).resolves.toEqual({ kind: 'unavailable' })

    // 3. When REST succeeds with no older matching releases, minimum still resolves to not-available.
    netFetchMock.mockImplementation(async (url: string) =>
      url.endsWith('/releases.atom')
        ? atomFeed('v2.0.0-rc.1', new Date(NOW - DAY_MS).toISOString())
        : new Response('[]', { status: 200, headers: { 'content-type': 'application/json' } })
    )
    await expect(
      resolveRemoteServerReleaseTarget(
        { currentVersion: '2.0.0', hostPlatform: 'win32', installMode: 'interactive' },
        {},
        {
          teamPolicy: { orgIds: ['org'], minimumVersion: '2.0.1' },
          emergencyFloor: null,
          memberChannel: null,
          getUpdateDelayDays: () => 0
        },
        { now: () => NOW }
      )
    ).resolves.toEqual({ kind: 'not-available', delayedUpdate: null })

    // 4. Team minimum + 7-day delay + ready Atom candidate (v2.0.2, published yesterday) + REST 503 -> offers v2.0.2.
    stubRest503('v2.0.2', new Date(NOW - DAY_MS).toISOString())
    const readyProbe = async () => ({ readiness: 'ready' as const, daemonProtocolVersion: null })
    const atomFallbackResult = await resolveRemoteServerReleaseTarget(
      { currentVersion: '2.0.0', hostPlatform: 'linux', installMode: 'interactive' },
      {},
      {
        teamPolicy: { orgIds: ['org'], minimumVersion: '2.0.1', updateDelayDays: 7 },
        emergencyFloor: null,
        memberChannel: null,
        getUpdateDelayDays: () => 0
      },
      { now: () => NOW, probeTagReadiness: readyProbe }
    )
    expect(atomFallbackResult.kind).toBe('target')
    if (atomFallbackResult.kind === 'target') {
      expect(atomFallbackResult.targetTag).toBe('v2.0.2')
    }

    // 5. Same team minimum + 7-day delay with NO qualifying Atom candidate + REST 503 -> unavailable.
    stubRest503('v2.0.0-rc.1', new Date(NOW - DAY_MS).toISOString())
    await expect(
      resolveRemoteServerReleaseTarget(
        { currentVersion: '2.0.0', hostPlatform: 'linux', installMode: 'interactive' },
        {},
        {
          teamPolicy: { orgIds: ['org'], minimumVersion: '2.0.1', updateDelayDays: 7 },
          emergencyFloor: null,
          memberChannel: null,
          getUpdateDelayDays: () => 0
        },
        { now: () => NOW, probeTagReadiness: readyProbe }
      )
    ).resolves.toEqual({ kind: 'unavailable' })

    // 6. Successful REST history still prefers the older aged-out qualifying release (v2.0.1) over yesterday's v2.0.2.
    netFetchMock.mockImplementation(async (url: string) =>
      url.endsWith('/releases.atom')
        ? atomFeed('v2.0.2', new Date(NOW - DAY_MS).toISOString())
        : new Response(
            JSON.stringify([
              {
                tag_name: 'v2.0.1',
                published_at: new Date(NOW - 10 * DAY_MS).toISOString(),
                assets: [{ name: 'orca-server-sha256sums.txt' }]
              }
            ]),
            { status: 200, headers: { 'content-type': 'application/json' } }
          )
    )
    const agedHeadless = await resolveRemoteServerReleaseTarget(
      { currentVersion: '2.0.0', hostPlatform: 'linux', installMode: 'supervised-headless-serve' },
      {},
      {
        teamPolicy: { orgIds: ['org'], minimumVersion: '2.0.1', updateDelayDays: 7 },
        emergencyFloor: null,
        memberChannel: null,
        getUpdateDelayDays: () => 0
      },
      { now: () => NOW, probeTagReadiness: readyProbe }
    )
    expect(agedHeadless).toEqual({
      kind: 'target',
      targetTag: 'v2.0.1',
      delayedUpdate: {
        version: '2.0.2',
        releasedAt: new Date(NOW - DAY_MS).toISOString(),
        availableAt: new Date(NOW + 6 * DAY_MS).toISOString(),
        delayDays: 7
      }
    })

    // 7. Truncated history walk (100-release cap of 5 full pages of RCs) returns unavailable and is not cached as exhaustive.
    let truncatedPageCalls = 0
    netFetchMock.mockImplementation(async (url: string) => {
      if (url.endsWith('/releases.atom')) {
        return atomFeed('v2.0.0-rc.1', new Date(NOW - DAY_MS).toISOString())
      }
      truncatedPageCalls += 1
      const rcPage = Array.from({ length: 20 }, (_, i) => ({
        tag_name: `v2.1.0-rc.${truncatedPageCalls * 20 + i}`,
        published_at: new Date(NOW - DAY_MS).toISOString(),
        assets: [{ name: 'latest-linux.yml' }, { name: 'latest-linux-arm64.yml' }]
      }))
      return new Response(JSON.stringify(rcPage), {
        status: 200,
        headers: { 'content-type': 'application/json' }
      })
    })
    await expect(
      resolveRemoteServerReleaseTarget(
        { currentVersion: '2.0.0', hostPlatform: 'linux', installMode: 'interactive' },
        {},
        {
          teamPolicy: { orgIds: ['org'] },
          emergencyFloor: '2.0.1',
          memberChannel: null,
          getUpdateDelayDays: () => 0
        },
        { now: () => NOW, probeTagReadiness: readyProbe }
      )
    ).resolves.toEqual({ kind: 'unavailable' })
    expect(truncatedPageCalls).toBe(5)

    // Subsequent check is NOT served from a bogus exhaustive cache and finds a ready stable release.
    netFetchMock.mockImplementation(async (url: string) =>
      url.endsWith('/releases.atom')
        ? atomFeed('v2.0.0-rc.1', new Date(NOW - DAY_MS).toISOString())
        : new Response(
            JSON.stringify([
              {
                tag_name: 'v2.0.2',
                published_at: new Date(NOW - DAY_MS).toISOString(),
                assets: [{ name: 'latest-linux.yml' }, { name: 'latest-linux-arm64.yml' }]
              }
            ]),
            { status: 200, headers: { 'content-type': 'application/json' } }
          )
    )
    await expect(
      resolveRemoteServerReleaseTarget(
        { currentVersion: '2.0.0', hostPlatform: 'linux', installMode: 'interactive' },
        {},
        {
          teamPolicy: { orgIds: ['org'] },
          emergencyFloor: '2.0.1',
          memberChannel: null,
          getUpdateDelayDays: () => 0
        },
        { now: () => NOW, probeTagReadiness: readyProbe }
      )
    ).resolves.toEqual({ kind: 'target', targetTag: 'v2.0.2', delayedUpdate: null })

    // 7b. Truncated REST with a fresh unready v2.0.2 + 99 RCs must not suppress a ready Atom v2.0.3 under minimum + delay.
    let truncatedFallbackPage = 0
    netFetchMock.mockImplementation(async (url: string) => {
      if (url.endsWith('/releases.atom')) {
        return atomFeed('v2.0.3', new Date(NOW - DAY_MS).toISOString())
      }
      truncatedFallbackPage += 1
      const pageEntries = Array.from({ length: 20 }, (_, i) =>
        truncatedFallbackPage === 1 && i === 0
          ? {
              tag_name: 'v2.0.2',
              published_at: new Date(NOW - DAY_MS).toISOString(),
              assets: [{ name: 'latest-linux.yml' }, { name: 'latest-linux-arm64.yml' }]
            }
          : {
              tag_name: `v2.1.0-rc.${truncatedFallbackPage * 20 + i}`,
              published_at: new Date(NOW - DAY_MS).toISOString(),
              assets: [{ name: 'latest-linux.yml' }, { name: 'latest-linux-arm64.yml' }]
            }
      )
      return new Response(JSON.stringify(pageEntries), {
        status: 200,
        headers: { 'content-type': 'application/json' }
      })
    })
    const truncatedAtomFallback = await resolveRemoteServerReleaseTarget(
      { currentVersion: '2.0.0', hostPlatform: 'linux', installMode: 'interactive' },
      {},
      {
        teamPolicy: { orgIds: ['org'], minimumVersion: '2.0.1', updateDelayDays: 7 },
        emergencyFloor: null,
        memberChannel: null,
        getUpdateDelayDays: () => 0
      },
      {
        now: () => NOW,
        probeTagReadiness: async (tag) => ({
          readiness: tag === 'v2.0.3' ? 'ready' : 'unavailable',
          daemonProtocolVersion: null
        })
      }
    )
    expect(truncatedAtomFallback.kind).toBe('target')
    if (truncatedAtomFallback.kind === 'target') {
      expect(truncatedAtomFallback.targetTag).toBe('v2.0.3')
    }

    // 8. Rate-limited REST history failure surfaces the existing rateLimitedInMinutes* coded message through the policy gate.
    netFetchMock.mockImplementation(async (url: string) =>
      url.endsWith('/releases.atom')
        ? atomFeed('v2.0.0-rc.1', new Date(NOW - DAY_MS).toISOString())
        : new Response('', { status: 429, headers: { 'retry-after': '300' } })
    )
    const rateLimitedGate = await enforceRemoteServerUpdaterPolicy({
      method: 'updater.check',
      params: {},
      runtimeId: 'rt_1',
      getPolicyContext: () => ({
        teamPolicy: { orgIds: ['org'] },
        emergencyFloor: '2.0.1',
        memberChannel: null,
        getUpdateDelayDays: () => 0
      }),
      getHostStatus: async () => makeStatus({ appVersion: '2.0.0', hostPlatform: 'freebsd' }),
      deps: { now: () => NOW }
    })
    expect(rateLimitedGate).toMatchObject({
      kind: 'respond',
      response: {
        ok: true,
        result: {
          status: {
            state: 'error',
            messageCode: 'rateLimitedInMinutesSignedOut',
            messageParams: { count: 5 },
            userInitiated: true
          }
        }
      }
    })

    netFetchMock.mockReset()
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
