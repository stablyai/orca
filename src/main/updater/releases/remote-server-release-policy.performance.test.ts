import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  createRemoteServerUpdateApprovalStore,
  resolveRemoteServerReleaseTarget
} from './remote-server-release-policy'
import {
  loadSharedAssetReadiness,
  loadSharedAtomFeed,
  loadSharedOlderReleases,
  resetReleaseDiscoveryCachesForTests
} from './updater-release-discovery-cache'
import { enforceRemoteServerUpdaterPolicy } from '../../ipc/runtime-environments/connectivity/runtime-environment-updater-policy-gate'
import type { DatedReleaseTag } from './updater-release-delay'

const DAY_MS = 24 * 60 * 60 * 1000
const NOW = Date.UTC(2026, 10, 30, 12, 0, 0)

function datedTag(version: string, ageDays: number): DatedReleaseTag {
  return { tag: `v${version}`, version, releasedAt: NOW - ageDays * DAY_MS }
}

describe('remote-server release policy performance contracts', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(NOW)
    resetReleaseDiscoveryCachesForTests()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('coalesces concurrent release discovery across N=10 and 10N=100 paired hosts to constant network work', async () => {
    for (const hostCount of [10, 100]) {
      resetReleaseDiscoveryCachesForTests()
      let atomFetches = 0
      let olderFetches = 0
      let readinessProbes = 0

      const feedTags = [
        datedTag('2.1.6', 1),
        datedTag('2.1.5', 2),
        datedTag('2.1.4', 3),
        datedTag('2.1.3', 4),
        datedTag('2.1.2', 5),
        datedTag('2.1.1', 6)
      ]
      const olderTags = [datedTag('2.1.0', 10), datedTag('2.0.0', 20)]

      const results = await Promise.all(
        Array.from({ length: hostCount }, () =>
          resolveRemoteServerReleaseTarget(
            {
              currentVersion: '2.0.0',
              hostPlatform: 'linux',
              installMode: 'supervised-headless-serve'
            },
            undefined,
            {
              teamPolicy: { orgIds: ['org_a'], updateDelayDays: 7 },
              emergencyFloor: null,
              memberChannel: null,
              getUpdateDelayDays: () => 0
            },
            {
              now: NOW,
              fetchFeedTags: () =>
                loadSharedAtomFeed(async () => {
                  atomFetches += 1
                  await Promise.resolve()
                  return feedTags
                }, NOW),
              fetchOlderTags: (settlesDelay, currentNow) =>
                loadSharedOlderReleases(
                  'remote:linux-headless',
                  settlesDelay,
                  currentNow,
                  async () => {
                    olderFetches += 1
                    await Promise.resolve()
                    return olderTags
                  }
                ),
              probeTagReadiness: async (tag) => {
                const readiness = await loadSharedAssetReadiness(
                  `${tag}\0orca-server-sha256sums.txt\0manual`,
                  async () => {
                    readinessProbes += 1
                    await Promise.resolve()
                    return 'ready'
                  },
                  NOW
                )
                return { readiness, daemonProtocolVersion: null }
              }
            }
          )
        )
      )

      expect(results.every((res) => res.kind === 'target' && res.targetTag === 'v2.1.0')).toBe(true)
      expect(atomFetches).toBe(1)
      expect(olderFetches).toBe(1)
      // Two unique eligible candidates (v2.1.0 and v2.0.0), probed once each across all hosts.
      expect(readinessProbes).toBe(2)
    }
  })

  it('re-coalesces mixed-version concurrent older-release waiters at N=10 and 10N=100', async () => {
    for (const olderWaiters of [10, 100]) {
      resetReleaseDiscoveryCachesForTests()
      let loaderCalls = 0
      const shallow = [datedTag('2.1.0', 10)]
      const deep = [datedTag('2.1.0', 10), datedTag('1.5.0', 30)]

      const results = await Promise.all([
        // First caller settles on shallow history (version 2.1.0).
        loadSharedOlderReleases(
          'remote:mixed',
          (tags) => tags.some((t) => t.version === '2.1.0'),
          NOW,
          async () => {
            loaderCalls += 1
            await Promise.resolve()
            return shallow
          }
        ),
        // Remaining N / 10N callers need deeper history (version 1.5.0) and must coalesce onto one second loader.
        ...Array.from({ length: olderWaiters }, () =>
          loadSharedOlderReleases(
            'remote:mixed',
            (tags) => tags.some((t) => t.version === '1.5.0'),
            NOW,
            async () => {
              loaderCalls += 1
              await Promise.resolve()
              return deep
            }
          )
        )
      ])

      expect(loaderCalls).toBe(2)
      expect(results.slice(1).every((tags) => tags?.some((t) => t.version === '1.5.0'))).toBe(true)
    }
  })

  it('retains zero obsolete approvals across N=20 and 10N=200 retired hosts while preserving live-host approvals', async () => {
    for (const retiredCount of [20, 200]) {
      const approvals = createRemoteServerUpdateApprovalStore()
      const gates: (() => void)[] = []

      const pending = Array.from({ length: retiredCount + 1 }, (_, index) => {
        const id = index === retiredCount ? 'live_host' : `retired_${index}`
        const wait = new Promise<void>((resolve) => gates.push(resolve))
        return enforceRemoteServerUpdaterPolicy({
          environment: { id, runtimeId: `rt_${id}` },
          method: 'updater.check',
          params: {},
          getPolicyContext: () => ({
            teamPolicy: { orgIds: ['org_a'], updateChannel: 'stable' },
            emergencyFloor: null,
            memberChannel: null,
            getUpdateDelayDays: () => 0
          }),
          getCachedStatus: () => ({
            runtimeId: `rt_${id}`,
            rendererGraphEpoch: 1,
            graphStatus: 'ready',
            authoritativeWindowId: null,
            liveTabCount: 0,
            liveLeafCount: 0,
            appVersion: '2.0.0',
            hostPlatform: 'linux',
            remoteUpdateSupport: {
              installMode: 'supervised-headless-serve',
              automatic: true,
              reason: 'available'
            }
          }),
          readUpdaterSnapshot: async () => {
            throw new Error('should not query snapshot')
          },
          approvals,
          deps: {
            now: NOW,
            fetchFeedTags: async () => {
              await wait
              return [datedTag('2.1.0', 10)]
            },
            probeTagReadiness: async () => ({ readiness: 'ready', daemonProtocolVersion: null })
          }
        })
      })

      // Retire half via delete and half via external-removal prune while all checks are in flight.
      for (let i = 0; i < retiredCount / 2; i++) {
        approvals.delete(`retired_${i}`)
      }
      approvals.prune(new Set(['live_host']))

      for (const release of gates) {
        release()
      }
      await Promise.all(pending)

      expect(approvals.size()).toBe(1)
      expect(approvals.get('live_host')?.tags).toEqual(['v2.1.0'])
      approvals.delete('live_host')
      expect(approvals.size()).toBe(0)
    }
  })

  it('admits zero policy or discovery work after retirement at N=10 and 10N=100 while a live successor completes', async () => {
    for (const retiredCount of [10, 100]) {
      let retired = false
      let retiredPolicyReads = 0
      let retiredFeedReads = 0
      let retiredReadinessProbes = 0
      let releaseStatus!: () => void
      const statusReady = new Promise<void>((resolve) => {
        releaseStatus = resolve
      })
      const approvals = createRemoteServerUpdateApprovalStore()

      const retiredPending = Array.from({ length: retiredCount }, (_, index) =>
        enforceRemoteServerUpdaterPolicy({
          environment: { id: `retired_env_${index}`, runtimeId: 'before' },
          method: 'updater.check',
          params: {},
          approvals,
          isRetired: () => retired,
          getCachedStatus: () => null,
          readRuntimeStatus: async () => {
            await statusReady
            return {
              id: 'status.get',
              ok: true,
              _meta: { runtimeId: 'before' },
              result: {
                runtimeId: 'before',
                rendererGraphEpoch: 1,
                graphStatus: 'ready',
                authoritativeWindowId: null,
                liveTabCount: 0,
                liveLeafCount: 0,
                appVersion: '2.0.0',
                hostPlatform: 'linux',
                remoteUpdateSupport: {
                  installMode: 'supervised-headless-serve',
                  automatic: true,
                  reason: 'available'
                }
              }
            }
          },
          readUpdaterSnapshot: async () => {
            throw new Error('should not query snapshot after retirement')
          },
          getPolicyContext: () => {
            retiredPolicyReads++
            return {
              teamPolicy: undefined,
              emergencyFloor: null,
              memberChannel: null,
              getUpdateDelayDays: () => 0
            }
          },
          deps: {
            now: NOW,
            fetchFeedTags: async () => {
              retiredFeedReads++
              return [datedTag('2.1.0', 10)]
            },
            probeTagReadiness: async () => {
              retiredReadinessProbes++
              return { readiness: 'ready', daemonProtocolVersion: null }
            }
          }
        })
      )

      retired = true
      approvals.prune(new Set())
      releaseStatus()
      const retiredResults = await Promise.all(retiredPending)

      expect(retiredPolicyReads).toBe(0)
      expect(retiredFeedReads).toBe(0)
      expect(retiredReadinessProbes).toBe(0)
      expect(approvals.size()).toBe(0)
      expect(retiredResults.every((result) => result.kind === 'respond')).toBe(true)

      const liveResult = await enforceRemoteServerUpdaterPolicy({
        environment: { id: 'live_successor', runtimeId: 'after' },
        method: 'updater.check',
        params: {},
        approvals,
        isRetired: () => false,
        getCachedStatus: () => ({
          runtimeId: 'after',
          rendererGraphEpoch: 1,
          graphStatus: 'ready',
          authoritativeWindowId: null,
          liveTabCount: 0,
          liveLeafCount: 0,
          appVersion: '2.0.0',
          hostPlatform: 'linux',
          remoteUpdateSupport: {
            installMode: 'supervised-headless-serve',
            automatic: true,
            reason: 'available'
          }
        }),
        readUpdaterSnapshot: async () => {
          throw new Error('should not query snapshot')
        },
        getPolicyContext: () => ({
          teamPolicy: undefined,
          emergencyFloor: null,
          memberChannel: null,
          getUpdateDelayDays: () => 0
        }),
        deps: {
          now: NOW,
          fetchFeedTags: async () => [datedTag('2.1.0', 10)],
          probeTagReadiness: async () => ({ readiness: 'ready', daemonProtocolVersion: null })
        }
      })
      expect(liveResult).toMatchObject({
        kind: 'forward',
        params: { targetTag: 'v2.1.0' }
      })
      expect(approvals.size()).toBe(1)
    }
  })
})
