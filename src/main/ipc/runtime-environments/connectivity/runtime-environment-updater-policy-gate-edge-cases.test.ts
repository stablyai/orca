import { describe, expect, it } from 'vitest'
import type { RemoteServerUpdateSupport } from '../../../../shared/remote-runtime/host-catalog/remote-server-update'
import {
  runRemoteServerUpdate,
  type RemoteServerUpdateEntry
} from '../../../../shared/remote-runtime/host-updates/remote-server-update-coordinator'
import type { RuntimeStatus } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import {
  createRemoteServerUpdateApprovalStore,
  type RemoteServerUpdatePolicyContext
} from '../../../updater/releases/remote-server-release-policy'
import type { DatedReleaseTag } from '../../../updater/releases/updater-release-delay'
import { enforceRemoteServerUpdaterPolicy } from './runtime-environment-updater-policy-gate'

const DAY_MS = 24 * 60 * 60 * 1000
const NOW = Date.UTC(2026, 10, 30, 12, 0, 0)
const READY = async () => ({ readiness: 'ready' as const, daemonProtocolVersion: null })
const HEADLESS_SUPPORT: RemoteServerUpdateSupport = {
  installMode: 'supervised-headless-serve',
  automatic: true,
  reason: 'available'
}

function datedTag(version: string, ageDays: number): DatedReleaseTag {
  return { tag: `v${version}`, version, releasedAt: NOW - ageDays * DAY_MS }
}

function runtimeStatus(appVersion: string, runtimeId = 'rt_1'): RuntimeStatus {
  return {
    runtimeId,
    rendererGraphEpoch: 1,
    graphStatus: 'ready',
    authoritativeWindowId: null,
    liveTabCount: 0,
    liveLeafCount: 0,
    appVersion,
    hostPlatform: 'linux',
    remoteUpdateSupport: HEADLESS_SUPPORT
  }
}

describe('enforceRemoteServerUpdaterPolicy edge cases', () => {
  it('rejects malformed updater.check params, preserves sibling tokens, revalidates raised delay, and treats already-reached delayed target as current', async () => {
    // 1. Malformed targetTag is rejected instead of forwarded past client policy.
    const invalidGate = await enforceRemoteServerUpdaterPolicy({
      environment: { id: 'env_bad', runtimeId: 'rt_1' },
      method: 'updater.check',
      params: { targetTag: '' },
      getPolicyContext: () => ({
        teamPolicy: { orgIds: ['org_a'], updateChannel: 'stable' },
        emergencyFloor: null,
        memberChannel: null,
        getUpdateDelayDays: () => 0
      }),
      getCachedStatus: () => runtimeStatus('2.0.0'),
      readUpdaterSnapshot: async () => {
        throw new Error('should not contact server for invalid params')
      }
    })
    expect(invalidGate).toMatchObject({
      kind: 'respond',
      response: { ok: false, error: { code: 'invalid_params' } }
    })

    // 2. Concurrent routine not-available check does not wipe sibling ignoreUpdateDelay check's token.
    const approvals = createRemoteServerUpdateApprovalStore()
    let releaseBypass!: () => void
    const bypassWait = new Promise<void>((resolve) => {
      releaseBypass = resolve
    })
    const delayContext: RemoteServerUpdatePolicyContext = {
      teamPolicy: undefined,
      emergencyFloor: null,
      memberChannel: null,
      getUpdateDelayDays: () => 7
    }
    const bypassPromise = enforceRemoteServerUpdaterPolicy({
      environment: { id: 'env_concurrent', runtimeId: 'rt_1' },
      method: 'updater.check',
      params: { ignoreUpdateDelay: true },
      getPolicyContext: () => delayContext,
      getCachedStatus: () => runtimeStatus('2.0.0'),
      readUpdaterSnapshot: async () => {
        throw new Error('not needed')
      },
      approvals,
      deps: {
        now: NOW,
        fetchFeedTags: async () => {
          await bypassWait
          return [datedTag('2.2.0', 1)]
        },
        probeTagReadiness: READY
      }
    })
    const routineResult = await enforceRemoteServerUpdaterPolicy({
      environment: { id: 'env_concurrent', runtimeId: 'rt_1' },
      method: 'updater.check',
      params: {},
      getPolicyContext: () => delayContext,
      getCachedStatus: () => runtimeStatus('2.0.0'),
      readUpdaterSnapshot: async () => {
        throw new Error('not needed')
      },
      approvals,
      deps: {
        now: NOW,
        fetchFeedTags: async () => [datedTag('2.2.0', 1)],
        fetchOlderTags: async () => [],
        probeTagReadiness: READY
      }
    })
    expect(routineResult).toMatchObject({
      kind: 'respond',
      response: { ok: true, result: { status: { state: 'not-available' } } }
    })
    releaseBypass()
    const bypassResult = await bypassPromise
    expect(bypassResult).toMatchObject({ kind: 'forward', params: { targetTag: 'v2.2.0' } })
    expect(approvals.get('env_concurrent')?.tags).toEqual(['v2.2.0'])

    // 3. Raising delay from 1d to 7d after downloading a 20d-old release revalidates and allows install.
    const raisedDelayApprovals = createRemoteServerUpdateApprovalStore()
    let memberDelay = 1
    const dynamicContext = (): RemoteServerUpdatePolicyContext => ({
      teamPolicy: undefined,
      emergencyFloor: null,
      memberChannel: null,
      getUpdateDelayDays: () => memberDelay
    })
    await enforceRemoteServerUpdaterPolicy({
      environment: { id: 'env_raise', runtimeId: 'rt_1' },
      method: 'updater.check',
      params: {},
      getPolicyContext: dynamicContext,
      getCachedStatus: () => runtimeStatus('2.0.0'),
      readUpdaterSnapshot: async () => {
        throw new Error('not needed')
      },
      approvals: raisedDelayApprovals,
      deps: {
        now: NOW,
        fetchFeedTags: async () => [datedTag('2.1.0', 20)],
        fetchOlderTags: async () => [],
        probeTagReadiness: READY
      }
    })
    memberDelay = 7
    const revalidatedInstall = await enforceRemoteServerUpdaterPolicy({
      environment: { id: 'env_raise', runtimeId: 'rt_1' },
      method: 'updater.install',
      params: undefined,
      getPolicyContext: dynamicContext,
      getCachedStatus: () => runtimeStatus('2.0.0'),
      readUpdaterSnapshot: async () => ({
        id: 'updater.getStatus',
        ok: true,
        result: {
          appVersion: '2.0.0',
          runtimeId: 'rt_1',
          support: HEADLESS_SUPPORT,
          status: { state: 'downloaded', version: '2.1.0' }
        },
        _meta: { runtimeId: 'rt_1' }
      }),
      approvals: raisedDelayApprovals,
      deps: {
        now: NOW,
        fetchFeedTags: async () => [datedTag('2.1.0', 20)],
        fetchOlderTags: async () => [],
        probeTagReadiness: READY
      }
    })
    expect(revalidatedInstall).toEqual({ kind: 'forward', params: undefined })

    // 4. Delayed check returns current when another client already installed entry.targetVersion.
    const reachedEntry: RemoteServerUpdateEntry = {
      environmentId: 'env_reached',
      name: 'Already Updated Server',
      phase: 'available',
      currentVersion: '2.0.0',
      targetVersion: '2.1.0',
      runtimeId: 'rt_old',
      liveTabCount: 0,
      liveLeafCount: 0,
      progress: null,
      error: null,
      support: HEADLESS_SUPPORT
    }
    const reachedResult = await runRemoteServerUpdate(
      reachedEntry,
      {
        getRuntimeStatus: async () => runtimeStatus('2.1.0', 'rt_new'),
        getUpdaterStatus: async () => ({
          appVersion: '2.1.0',
          runtimeId: 'rt_new',
          support: HEADLESS_SUPPORT,
          status: { state: 'idle' }
        }),
        check: async () => ({
          appVersion: '2.1.0',
          runtimeId: 'rt_new',
          support: HEADLESS_SUPPORT,
          status: {
            state: 'not-available',
            userInitiated: true,
            delayedUpdate: {
              version: '2.2.0',
              releasedAt: new Date(NOW - DAY_MS).toISOString(),
              availableAt: new Date(NOW + 6 * DAY_MS).toISOString(),
              delayDays: 7
            }
          }
        }),
        download: async () => {
          throw new Error('should not download')
        },
        install: async () => {
          throw new Error('should not install')
        },
        wait: async () => undefined
      },
      () => undefined
    )
    expect(reachedResult).toMatchObject({ phase: 'current', currentVersion: '2.1.0' })
  })

  it('blocks downloaded install when disableUpdates is enabled after policy change or desktop restart with zero delay', async () => {
    const approvals = createRemoteServerUpdateApprovalStore()
    let teamPolicy: { orgIds: readonly string[]; disableUpdates?: boolean } | undefined
    const readDownloadedSnapshot = async () => ({
      id: 'updater.getStatus',
      ok: true as const,
      result: {
        appVersion: '2.0.0',
        runtimeId: 'rt_1',
        support: HEADLESS_SUPPORT,
        status: { state: 'downloaded' as const, version: '2.1.0' }
      },
      _meta: { runtimeId: 'rt_1' }
    })

    const initialCheck = await enforceRemoteServerUpdaterPolicy({
      environment: { id: 'env_disable', runtimeId: 'rt_1' },
      method: 'updater.check',
      params: {},
      getPolicyContext: () => ({
        teamPolicy,
        emergencyFloor: null,
        memberChannel: null,
        getUpdateDelayDays: () => 0
      }),
      getCachedStatus: () => runtimeStatus('2.0.0'),
      readUpdaterSnapshot: readDownloadedSnapshot,
      approvals,
      deps: {
        now: NOW,
        fetchFeedTags: async () => [datedTag('2.1.0', 20)],
        probeTagReadiness: READY
      }
    })
    expect(initialCheck).toMatchObject({ kind: 'forward', params: { targetTag: 'v2.1.0' } })

    // Policy changed after download: disableUpdates=true must block install even with delayDays=0.
    teamPolicy = { orgIds: ['org_a'], disableUpdates: true }
    const blockedAfterPolicyChange = await enforceRemoteServerUpdaterPolicy({
      environment: { id: 'env_disable', runtimeId: 'rt_1' },
      method: 'updater.install',
      params: undefined,
      getPolicyContext: () => ({
        teamPolicy,
        emergencyFloor: null,
        memberChannel: null,
        getUpdateDelayDays: () => 0
      }),
      getCachedStatus: () => runtimeStatus('2.0.0'),
      readUpdaterSnapshot: readDownloadedSnapshot,
      approvals,
      deps: { now: NOW }
    })
    expect(blockedAfterPolicyChange).toMatchObject({
      kind: 'respond',
      response: { ok: false, error: { code: 'remote_update_policy_blocked' } }
    })

    // Cold install after desktop restart (empty approval store): disableUpdates=true still blocks.
    const coldRestartApprovals = createRemoteServerUpdateApprovalStore()
    const blockedColdRestart = await enforceRemoteServerUpdaterPolicy({
      environment: { id: 'env_disable', runtimeId: 'rt_1' },
      method: 'updater.install',
      params: undefined,
      getPolicyContext: () => ({
        teamPolicy,
        emergencyFloor: null,
        memberChannel: null,
        getUpdateDelayDays: () => 0
      }),
      getCachedStatus: () => runtimeStatus('2.0.0'),
      readUpdaterSnapshot: readDownloadedSnapshot,
      approvals: coldRestartApprovals,
      deps: { now: NOW }
    })
    expect(blockedColdRestart).toMatchObject({
      kind: 'respond',
      response: { ok: false, error: { code: 'remote_update_policy_blocked' } }
    })
  })

  it('stops retired update checks from admitting history, readiness probes, and stable fallback while preserving live siblings', async () => {
    const approvals = createRemoteServerUpdateApprovalStore()
    let releaseFeed!: (tags: { tag: string; version: string; releasedAt: number | null }[]) => void
    const sharedFeedPromise = new Promise<
      { tag: string; version: string; releasedAt: number | null }[]
    >((resolve) => {
      releaseFeed = resolve
    })
    let historyCalls = 0
    let probeCalls = 0
    let stableFallbackCalls = 0
    let retiredGroup = false

    const retiredChecks = Array.from({ length: 10 }, (_, index) =>
      enforceRemoteServerUpdaterPolicy({
        environment: { id: `env_ret_${index}`, runtimeId: `rt_${index}` },
        method: 'updater.check',
        params: {},
        getPolicyContext: () => ({
          teamPolicy: undefined,
          emergencyFloor: null,
          memberChannel: null,
          getUpdateDelayDays: () => 7
        }),
        getCachedStatus: () => runtimeStatus('2.0.0', `rt_${index}`),
        readUpdaterSnapshot: async () => {
          throw new Error('should not read snapshot')
        },
        isRetired: () => retiredGroup,
        approvals,
        deps: {
          now: NOW,
          fetchFeedTags: () => sharedFeedPromise,
          fetchOlderTags: async () => {
            historyCalls += 1
            return [datedTag('2.1.0', 20)]
          },
          probeTagReadiness: async () => {
            probeCalls += 1
            return { readiness: 'ready', daemonProtocolVersion: null }
          },
          fetchLatestStableTag: async () => {
            stableFallbackCalls += 1
            return 'v2.1.0'
          }
        }
      })
    )

    // Retire all 10 callers while the feed fetch is still in flight.
    retiredGroup = true
    releaseFeed([datedTag('2.2.0', 1)])
    const retiredResults = await Promise.all(retiredChecks)
    for (const result of retiredResults) {
      expect(result).toMatchObject({
        kind: 'respond',
        response: { ok: false, error: { code: 'remote_runtime_unavailable' } }
      })
    }
    expect(historyCalls).toBe(0)
    expect(probeCalls).toBe(0)
    expect(stableFallbackCalls).toBe(0)
    expect(approvals.size()).toBe(0)

    // Now test retirement during history discovery alongside a live sibling sharing the same I/O.
    let releaseHistory!: (
      tags: { tag: string; version: string; releasedAt: number | null }[]
    ) => void
    const sharedHistoryPromise = new Promise<
      { tag: string; version: string; releasedAt: number | null }[]
    >((resolve) => {
      releaseHistory = resolve
    })
    let retiredDuringHistory = false
    const retiredProbeTargets: string[] = []
    const liveProbeTargets: string[] = []

    const retiredHistoryCheck = enforceRemoteServerUpdaterPolicy({
      environment: { id: 'env_ret_hist', runtimeId: 'rt_ret_hist' },
      method: 'updater.check',
      params: {},
      getPolicyContext: () => ({
        teamPolicy: undefined,
        emergencyFloor: null,
        memberChannel: null,
        getUpdateDelayDays: () => 7
      }),
      getCachedStatus: () => runtimeStatus('2.0.0', 'rt_ret_hist'),
      readUpdaterSnapshot: async () => {
        throw new Error('should not read snapshot')
      },
      isRetired: () => retiredDuringHistory,
      approvals,
      deps: {
        now: NOW,
        fetchFeedTags: async () => [datedTag('2.2.0', 1)],
        fetchOlderTags: () => sharedHistoryPromise,
        probeTagReadiness: async (tag) => {
          retiredProbeTargets.push(tag)
          return { readiness: 'ready', daemonProtocolVersion: null }
        },
        fetchLatestStableTag: async () => {
          stableFallbackCalls += 1
          return 'v2.1.0'
        }
      }
    })

    const liveSiblingCheck = enforceRemoteServerUpdaterPolicy({
      environment: { id: 'env_live_sibling', runtimeId: 'rt_live' },
      method: 'updater.check',
      params: {},
      getPolicyContext: () => ({
        teamPolicy: undefined,
        emergencyFloor: null,
        memberChannel: null,
        getUpdateDelayDays: () => 7
      }),
      getCachedStatus: () => runtimeStatus('2.0.0', 'rt_live'),
      readUpdaterSnapshot: async () => {
        throw new Error('should not read snapshot')
      },
      isRetired: () => false,
      approvals,
      deps: {
        now: NOW,
        fetchFeedTags: async () => [datedTag('2.2.0', 1)],
        fetchOlderTags: () => sharedHistoryPromise,
        probeTagReadiness: async (tag) => {
          liveProbeTargets.push(tag)
          return { readiness: 'ready', daemonProtocolVersion: null }
        }
      }
    })

    await Promise.resolve()
    await Promise.resolve()
    retiredDuringHistory = true
    releaseHistory([datedTag('2.1.0', 20)])

    const [retiredHistoryResult, liveSiblingResult] = await Promise.all([
      retiredHistoryCheck,
      liveSiblingCheck
    ])
    expect(retiredHistoryResult).toMatchObject({
      kind: 'respond',
      response: { ok: false, error: { code: 'remote_runtime_unavailable' } }
    })
    expect(liveSiblingResult).toMatchObject({
      kind: 'forward',
      params: { targetTag: 'v2.1.0', ignoreUpdateDelay: false }
    })
    expect(retiredProbeTargets).toEqual([])
    expect(liveProbeTargets).toEqual(['v2.1.0'])
    expect(stableFallbackCalls).toBe(0)
    expect(approvals.get('env_ret_hist')).toBeNull()
    expect(approvals.get('env_live_sibling')?.tags).toEqual(['v2.1.0'])
  })
})
