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
})
