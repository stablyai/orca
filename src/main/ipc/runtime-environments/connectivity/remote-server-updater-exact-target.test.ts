import { describe, expect, it, vi } from 'vitest'
import {
  REMOTE_SERVER_UPDATE_CAPABILITY,
  REMOTE_SERVER_UPDATE_PINNED_CAPABILITY
} from '../../../../shared/remote-runtime/host-catalog/remote-server-update'
import type { RuntimeStatus } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type {
  RemoteServerPolicyContext,
  RemoteServerReleaseDeps
} from '../../../updater/releases/remote-server-release-policy'
import type { PlatformManifestStatus } from '../../../updater/releases/updater-release-readiness'
import type { TeamUpdatePolicy } from '../../../updater/releases/updater-release-policy'
import { enforceRemoteServerUpdaterPolicy } from './remote-server-updater-policy-gate'

vi.mock('electron', () => ({ app: { isPackaged: true, getVersion: () => '2.0.0' } }))

const ready: PlatformManifestStatus = { readiness: 'ready', daemonProtocolVersion: null }

function hostStatus(overrides: Partial<RuntimeStatus> = {}): RuntimeStatus {
  return {
    runtimeId: 'rt_host',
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
    remoteUpdateSupport: { installMode: 'interactive', automatic: true, reason: 'available' },
    ...overrides
  }
}

function policy(teamPolicy?: TeamUpdatePolicy): () => RemoteServerPolicyContext {
  return () => ({ teamPolicy, emergencyFloor: null, memberChannel: null, getUpdateDelayDays: null })
}

function check(options: {
  params: Record<string, unknown>
  team?: TeamUpdatePolicy
  status?: RuntimeStatus | null
  probe?: PlatformManifestStatus
  fetchReleaseTags?: RemoteServerReleaseDeps['fetchReleaseTags']
}) {
  const resolveTarget = vi.fn()
  const probeTagReadiness = vi.fn(async () => options.probe ?? ready)
  const decision = enforceRemoteServerUpdaterPolicy({
    method: 'updater.check',
    params: options.params,
    runtimeId: 'rt_host',
    getPolicyContext: policy(options.team),
    getHostStatus: async () => (options.status === undefined ? hostStatus() : options.status),
    resolveTarget,
    deps: {
      probeTagReadiness,
      fetchReleaseTags: options.fetchReleaseTags,
      now: () => Date.UTC(2026, 11, 1)
    }
  })
  return { decision, resolveTarget, probeTagReadiness }
}

const refusal = (code: string) => ({ kind: 'respond', response: { ok: false, error: { code } } })

describe('exact remote update target', () => {
  it('forwards a valid requested tag unchanged and never resolves its own release', async () => {
    const { decision, resolveTarget, probeTagReadiness } = check({
      params: { targetTag: 'v2.1.0', includePrerelease: true }
    })
    await expect(decision).resolves.toEqual({
      kind: 'forward',
      params: { targetTag: 'v2.1.0' },
      validatedRuntimeId: 'rt_host'
    })
    expect(resolveTarget).not.toHaveBeenCalled()
    expect(probeTagReadiness).toHaveBeenCalledWith('v2.1.0', expect.anything(), undefined)
  })

  it('answers not-available, without forwarding, when the host is already at or past the target', async () => {
    for (const appVersion of ['2.1.0', '2.2.0']) {
      const { decision, probeTagReadiness } = check({
        params: { targetTag: 'v2.1.0' },
        status: hostStatus({ appVersion })
      })
      await expect(decision).resolves.toMatchObject({
        kind: 'respond',
        response: { ok: true, result: { status: { state: 'not-available' } } }
      })
      expect(probeTagReadiness).not.toHaveBeenCalled()
    }
  })

  it('refuses an rc target on a stable-only team and a perf target without the perf opt-in', async () => {
    await expect(
      check({
        params: { targetTag: 'v2.1.0-rc.1' },
        team: { orgIds: ['org'], updateChannel: 'stable' }
      }).decision
    ).resolves.toMatchObject(refusal('remote_update_policy_blocked'))
    await expect(
      check({ params: { targetTag: 'v2.1.0-rc.1.perf' } }).decision
    ).resolves.toMatchObject(refusal('remote_update_policy_blocked'))
    await expect(
      check({ params: { targetTag: 'v2.1.0-rc.1.perf', includePerfPrerelease: true } }).decision
    ).resolves.toEqual({
      kind: 'forward',
      params: { targetTag: 'v2.1.0-rc.1.perf', includePerfPrerelease: true },
      validatedRuntimeId: 'rt_host'
    })
  })

  it('admits only perf builds when the perf opt-in is the sole channel flag', async () => {
    // A perf selection drops the member delay, so it must not let ordinary builds skip it.
    for (const targetTag of ['v2.1.0-rc.1', 'v2.1.0']) {
      await expect(
        check({ params: { targetTag, includePerfPrerelease: true } }).decision
      ).resolves.toMatchObject(refusal('remote_update_policy_blocked'))
    }
  })

  it('reports a host already on the target as current even when team policy disables updates', async () => {
    const team = { orgIds: ['org'], disableUpdates: true }
    await expect(
      check({ params: { targetTag: 'v2.1.0' }, team, status: hostStatus({ appVersion: '2.1.0' }) })
        .decision
    ).resolves.toMatchObject({
      kind: 'respond',
      response: { ok: true, result: { status: { state: 'not-available' } } }
    })
    await expect(check({ params: { targetTag: 'v2.1.0' }, team }).decision).resolves.toMatchObject(
      refusal('remote_update_policy_blocked')
    )
  })

  it('refuses a release still inside the team delay and forwards it once aged out', async () => {
    const team = { orgIds: ['org'], updateDelayDays: 7 }
    const delayed = (oldEnough: boolean) => async () => ({
      tags: [],
      state: 'ready' as const,
      releaseDelay: {
        heldRelease: null,
        isTagOldEnough: () => oldEnough,
        hasTag: (tag: string) => tag === 'v2.1.0'
      }
    })
    await expect(
      check({ params: { targetTag: 'v2.1.0' }, team, fetchReleaseTags: delayed(false) }).decision
    ).resolves.toMatchObject(refusal('remote_update_requested_version_unavailable'))
    await expect(
      check({ params: { targetTag: 'v2.1.0' }, team, fetchReleaseTags: delayed(true) }).decision
    ).resolves.toMatchObject({ kind: 'forward', params: { targetTag: 'v2.1.0' } })
  })

  it('reports a release whose platform assets are not published as not ready', async () => {
    const { decision } = check({
      params: { targetTag: 'v2.1.0' },
      probe: { readiness: 'not-ready', daemonProtocolVersion: null }
    })
    await expect(decision).resolves.toMatchObject({
      kind: 'respond',
      response: { ok: true, result: { status: { state: 'error', messageCode: 'releaseNotReady' } } }
    })
  })

  it('fails closed for a target it cannot validate on the unmanaged pass-through paths', async () => {
    const unpinnable = hostStatus({ capabilities: [REMOTE_SERVER_UPDATE_CAPABILITY] })
    for (const status of [null, unpinnable]) {
      await expect(
        check({ params: { targetTag: 'v2.1.0' }, status }).decision
      ).resolves.toMatchObject(refusal('remote_update_requested_version_unavailable'))
      await expect(check({ params: {}, status }).decision).resolves.toMatchObject({
        kind: 'forward',
        params: {}
      })
    }
  })
})
