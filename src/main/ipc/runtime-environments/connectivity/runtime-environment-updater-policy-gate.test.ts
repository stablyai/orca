import { describe, expect, it, vi } from 'vitest'
import type {
  RemoteServerUpdateInstallResult,
  RemoteServerUpdaterSnapshot,
  RemoteServerUpdateSupport
} from '../../../../shared/remote-runtime/host-catalog/remote-server-update'
import { REMOTE_SERVER_UPDATE_CAPABILITY } from '../../../../shared/remote-runtime/host-catalog/remote-server-update'
import {
  runRemoteServerUpdate,
  type RemoteServerUpdateEntry,
  type RemoteServerUpdateTransport
} from '../../../../shared/remote-runtime/host-updates/remote-server-update-coordinator'
import type { RuntimeStatus } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { UpdaterCheckParams } from '../../../../shared/rpc-contract/updater/updater-params'
import { getCompiledSchema } from '../../../schema-validation/zod-schema-compilation'
import {
  createRemoteServerUpdateApprovalStore,
  type RemoteServerUpdatePolicyContext
} from '../../../updater/releases/remote-server-release-policy'
import type { DatedReleaseTag } from '../../../updater/releases/updater-release-delay'
import {
  enforceRemoteServerUpdaterPolicy,
  REMOTE_UPDATE_POLICY_BLOCKED_CODE
} from './runtime-environment-updater-policy-gate'
import { applyRelayedPhoneUpdaterPolicy } from '../../../runtime/mobile-desktop-relay/relayed-updater-policy'
import { RelayedPhoneReplies } from '../../../runtime/mobile-desktop-relay/relayed-phone-frames'
import type {
  MobileDesktopRelayHost,
  MobileDesktopRelayHosts
} from '../../../runtime/mobile-desktop-relay/mobile-desktop-relay-hosts'
import type { RelayLink } from '../../../runtime/mobile-desktop-relay/mobile-desktop-relay-link'

const DAY_MS = 24 * 60 * 60 * 1000
const NOW = Date.UTC(2026, 10, 30, 12, 0, 0)
const READY = async () => ({ readiness: 'ready' as const, daemonProtocolVersion: null })

function datedTag(version: string, ageDays: number): DatedReleaseTag {
  return { tag: `v${version}`, version, releasedAt: NOW - ageDays * DAY_MS }
}

const HEADLESS_SUPPORT: RemoteServerUpdateSupport = {
  installMode: 'supervised-headless-serve',
  automatic: true,
  reason: 'available'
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
    capabilities: [REMOTE_SERVER_UPDATE_CAPABILITY],
    remoteUpdateSupport: HEADLESS_SUPPORT
  }
}

describe('enforceRemoteServerUpdaterPolicy', () => {
  it('injects policy-allowed targetTag on updater.check and strips caller-supplied targetTag', async () => {
    const approvals = createRemoteServerUpdateApprovalStore()
    const readSnapshot = vi.fn()
    const gate = await enforceRemoteServerUpdaterPolicy({
      environment: { id: 'env_1', runtimeId: 'rt_1' },
      method: 'updater.check',
      params: { includePrerelease: true, targetTag: 'v9.9.9' },
      getPolicyContext: () => ({
        teamPolicy: { orgIds: ['org_a'], updateChannel: 'stable', updateDelayDays: 7 },
        emergencyFloor: null,
        memberChannel: null,
        getUpdateDelayDays: () => 0
      }),
      getCachedStatus: () => runtimeStatus('2.0.0'),
      readUpdaterSnapshot: readSnapshot,
      approvals,
      deps: {
        now: NOW,
        fetchFeedTags: async () => [
          datedTag('2.2.0-rc.1', 10),
          datedTag('2.1.5', 2),
          datedTag('2.1.0', 10)
        ],
        fetchOlderTags: async () => [],
        probeTagReadiness: READY
      }
    })

    expect(readSnapshot).not.toHaveBeenCalled()
    expect(gate).toEqual({
      kind: 'forward',
      params: {
        includePrerelease: false,
        includePerfPrerelease: false,
        ignoreUpdateDelay: false,
        targetTag: 'v2.1.0'
      }
    })
    if (gate.kind === 'forward') {
      expect(getCompiledSchema(UpdaterCheckParams).safeParse(gate.params).success).toBe(true)
    }
    expect(approvals.get('env_1')?.tags).toEqual(['v2.1.0'])
  })

  it('returns not-available with delayedUpdate directly without contacting the server when delay holds all newer releases', async () => {
    const approvals = createRemoteServerUpdateApprovalStore()
    const readSnapshot = vi.fn()
    const gate = await enforceRemoteServerUpdaterPolicy({
      environment: { id: 'env_1', runtimeId: 'rt_1' },
      method: 'updater.check',
      params: {},
      getPolicyContext: () => ({
        teamPolicy: { orgIds: ['org_a'], updateDelayDays: 7 },
        emergencyFloor: null,
        memberChannel: null,
        getUpdateDelayDays: () => 0
      }),
      getCachedStatus: () => runtimeStatus('2.1.0'),
      readUpdaterSnapshot: readSnapshot,
      approvals,
      deps: {
        now: NOW,
        fetchFeedTags: async () => [datedTag('2.1.5', 2), datedTag('2.1.0', 10)],
        fetchOlderTags: async () => [],
        probeTagReadiness: READY
      }
    })

    expect(readSnapshot).not.toHaveBeenCalled()
    expect(gate.kind).toBe('respond')
    if (gate.kind === 'respond' && gate.response.ok) {
      const snapshot = gate.response.result as RemoteServerUpdaterSnapshot
      expect(snapshot.status.state).toBe('not-available')
      if (snapshot.status.state === 'not-available') {
        expect(snapshot.status.delayedUpdate?.version).toBe('2.1.5')
        expect(snapshot.status.delayedUpdate?.delayDays).toBe(7)
      }
    }
  })

  it('refuses updater.install when desktop policy changes after download', async () => {
    const approvals = createRemoteServerUpdateApprovalStore()
    let currentContext: RemoteServerUpdatePolicyContext = {
      teamPolicy: { orgIds: ['org_a'], updateChannel: 'rc', updateDelayDays: 0 },
      emergencyFloor: null,
      memberChannel: null,
      getUpdateDelayDays: () => 0
    }

    const checkGate = await enforceRemoteServerUpdaterPolicy({
      environment: { id: 'env_1', runtimeId: 'rt_1' },
      method: 'updater.check',
      params: {},
      getPolicyContext: () => currentContext,
      getCachedStatus: () => runtimeStatus('2.0.0'),
      readUpdaterSnapshot: vi.fn(),
      approvals,
      deps: {
        now: NOW,
        fetchFeedTags: async () => [datedTag('2.1.0-rc.1', 1), datedTag('2.0.0', 10)],
        probeTagReadiness: READY
      }
    })
    expect(checkGate.kind).toBe('forward')

    // Team policy switches to stable before install runs.
    currentContext = {
      ...currentContext,
      teamPolicy: { orgIds: ['org_a'], updateChannel: 'stable', updateDelayDays: 0 }
    }

    const installGate = await enforceRemoteServerUpdaterPolicy({
      environment: { id: 'env_1', runtimeId: 'rt_1' },
      method: 'updater.install',
      params: undefined,
      getPolicyContext: () => currentContext,
      getCachedStatus: () => runtimeStatus('2.0.0'),
      readUpdaterSnapshot: async () => ({
        id: 'updater.getStatus',
        ok: true,
        result: {
          appVersion: '2.0.0',
          runtimeId: 'rt_1',
          support: HEADLESS_SUPPORT,
          status: { state: 'downloaded', version: '2.1.0-rc.1' }
        },
        _meta: { runtimeId: 'rt_1' }
      }),
      approvals
    })

    expect(installGate).toEqual({
      kind: 'respond',
      response: {
        id: 'updater.install',
        ok: false,
        error: {
          code: REMOTE_UPDATE_POLICY_BLOCKED_CODE,
          message: REMOTE_UPDATE_POLICY_BLOCKED_CODE
        },
        _meta: { runtimeId: 'rt_1' }
      }
    })
  })

  it('refuses install when an old server ignores targetTag and downloads a disallowed release', async () => {
    const approvals = createRemoteServerUpdateApprovalStore()
    const policyContext: RemoteServerUpdatePolicyContext = {
      teamPolicy: { orgIds: ['org_a'], updateDelayDays: 7 },
      emergencyFloor: null,
      memberChannel: null,
      getUpdateDelayDays: () => 0
    }
    const serverInstallSpy = vi.fn<() => Promise<RemoteServerUpdateInstallResult>>()
    const forwardedCheckParams: unknown[] = []
    let serverSnapshot: RemoteServerUpdaterSnapshot = {
      appVersion: '2.0.0',
      runtimeId: 'rt_old',
      support: { installMode: 'interactive', automatic: true, reason: 'available' },
      status: { state: 'idle' }
    }

    const transport: RemoteServerUpdateTransport = {
      getRuntimeStatus: async () => runtimeStatus('2.0.0', 'rt_old'),
      getUpdaterStatus: async () => serverSnapshot,
      check: async (_envId, options) => {
        const gate = await enforceRemoteServerUpdaterPolicy({
          environment: { id: 'env_old', runtimeId: 'rt_old' },
          method: 'updater.check',
          params: options,
          getPolicyContext: () => policyContext,
          getCachedStatus: () => runtimeStatus('2.0.0', 'rt_old'),
          readUpdaterSnapshot: async () => ({
            id: 'updater.getStatus',
            ok: true,
            result: serverSnapshot,
            _meta: { runtimeId: 'rt_old' }
          }),
          approvals,
          deps: {
            now: NOW,
            fetchFeedTags: async () => [datedTag('2.2.0', 1), datedTag('2.1.0', 10)],
            fetchOlderTags: async () => [],
            probeTagReadiness: READY
          }
        })
        if (gate.kind === 'respond') {
          if (!gate.response.ok) {
            throw new Error(gate.response.error.message)
          }
          return gate.response.result as RemoteServerUpdaterSnapshot
        }
        forwardedCheckParams.push(gate.params)
        // Old server ignores targetTag (v2.1.0) and offers unvetted 2.2.0 instead.
        serverSnapshot = {
          ...serverSnapshot,
          status: { state: 'available', version: '2.2.0', changelog: null }
        }
        return serverSnapshot
      },
      download: async () => {
        serverSnapshot = {
          ...serverSnapshot,
          status: { state: 'downloaded', version: '2.2.0' }
        }
        return serverSnapshot
      },
      install: async () => {
        const gate = await enforceRemoteServerUpdaterPolicy({
          environment: { id: 'env_old', runtimeId: 'rt_old' },
          method: 'updater.install',
          params: undefined,
          getPolicyContext: () => policyContext,
          getCachedStatus: () => runtimeStatus('2.0.0', 'rt_old'),
          readUpdaterSnapshot: async () => ({
            id: 'updater.getStatus',
            ok: true,
            result: serverSnapshot,
            _meta: { runtimeId: 'rt_old' }
          }),
          approvals
        })
        if (gate.kind === 'respond') {
          if (!gate.response.ok) {
            throw new Error(gate.response.error.message)
          }
          return gate.response.result as RemoteServerUpdateInstallResult
        }
        return serverInstallSpy()
      },
      wait: async () => undefined
    }

    const entry: RemoteServerUpdateEntry = {
      environmentId: 'env_old',
      name: 'Old Electron Server',
      phase: 'available',
      currentVersion: '2.0.0',
      targetVersion: '2.1.0',
      progress: null,
      runtimeId: 'rt_old',
      liveTabCount: 0,
      liveLeafCount: 0,
      support: serverSnapshot.support,
      error: null
    }

    const result = await runRemoteServerUpdate(entry, transport, () => undefined, {
      timing: { operationTimeoutMs: 5_000, reconnectTimeoutMs: 5_000, pollIntervalMs: 1 }
    })

    expect(forwardedCheckParams).toEqual([
      {
        includePrerelease: false,
        includePerfPrerelease: false,
        ignoreUpdateDelay: false,
        targetTag: 'v2.1.0'
      }
    ])
    expect(serverInstallSpy).not.toHaveBeenCalled()
    expect(result.phase).toBe('failed')
    expect(result.error).toBe(REMOTE_UPDATE_POLICY_BLOCKED_CODE)
  })

  it('completes an existing Electron paired-server update and short-circuits delayed checks without polling', async () => {
    const approvals = createRemoteServerUpdateApprovalStore()
    const unmanagedContext: RemoteServerUpdatePolicyContext = {
      teamPolicy: undefined,
      emergencyFloor: null,
      memberChannel: null,
      getUpdateDelayDays: () => 0
    }
    let electronStatus = runtimeStatus('2.0.0', 'rt_mac_1')
    electronStatus = {
      ...electronStatus,
      hostPlatform: 'darwin',
      remoteUpdateSupport: { installMode: 'interactive', automatic: true, reason: 'available' }
    }
    let snapshot: RemoteServerUpdaterSnapshot = {
      appVersion: '2.0.0',
      runtimeId: 'rt_mac_1',
      support: electronStatus.remoteUpdateSupport!,
      status: { state: 'idle' }
    }
    const transport: RemoteServerUpdateTransport = {
      getRuntimeStatus: async () => electronStatus,
      getUpdaterStatus: async () => snapshot,
      check: async (_envId, options) => {
        const gate = await enforceRemoteServerUpdaterPolicy({
          environment: { id: 'env_mac', runtimeId: 'rt_mac_1' },
          method: 'updater.check',
          params: options,
          getPolicyContext: () => unmanagedContext,
          getCachedStatus: () => electronStatus,
          readUpdaterSnapshot: async () => ({
            id: 'updater.getStatus',
            ok: true,
            result: snapshot,
            _meta: { runtimeId: 'rt_mac_1' }
          }),
          approvals,
          deps: {
            now: NOW,
            fetchFeedTags: async () => [datedTag('2.1.0', 1)],
            probeTagReadiness: READY
          }
        })
        expect(gate.kind).toBe('forward')
        snapshot = {
          ...snapshot,
          status: { state: 'available', version: '2.1.0', changelog: null }
        }
        return snapshot
      },
      download: async () => {
        snapshot = { ...snapshot, status: { state: 'downloaded', version: '2.1.0' } }
        return snapshot
      },
      install: async () => {
        const gate = await enforceRemoteServerUpdaterPolicy({
          environment: { id: 'env_mac', runtimeId: 'rt_mac_1' },
          method: 'updater.install',
          params: undefined,
          getPolicyContext: () => unmanagedContext,
          getCachedStatus: () => electronStatus,
          readUpdaterSnapshot: async () => ({
            id: 'updater.getStatus',
            ok: true,
            result: snapshot,
            _meta: { runtimeId: 'rt_mac_1' }
          }),
          approvals
        })
        expect(gate.kind).toBe('forward')
        electronStatus = { ...electronStatus, runtimeId: 'rt_mac_2', appVersion: '2.1.0' }
        return {
          accepted: true,
          fromVersion: '2.0.0',
          targetVersion: '2.1.0',
          runtimeId: 'rt_mac_1'
        }
      },
      wait: async () => undefined
    }

    const updated = await runRemoteServerUpdate(
      {
        environmentId: 'env_mac',
        name: 'Mac Electron Server',
        phase: 'available',
        currentVersion: '2.0.0',
        targetVersion: '2.1.0',
        progress: null,
        runtimeId: 'rt_mac_1',
        liveTabCount: 0,
        liveLeafCount: 0,
        support: snapshot.support,
        error: null
      },
      transport,
      () => undefined,
      { timing: { operationTimeoutMs: 5_000, reconnectTimeoutMs: 5_000, pollIntervalMs: 1 } }
    )
    expect(updated.phase).toBe('updated')
    expect(updated.currentVersion).toBe('2.1.0')
    expect(updated.runtimeId).toBe('rt_mac_2')

    // Delayed not-available returned directly by updater.check fails fast without polling getUpdaterStatus.
    const pollSpy = vi.fn()
    const delayedResult = await runRemoteServerUpdate(
      {
        environmentId: 'env_mac',
        name: 'Mac Electron Server',
        phase: 'available',
        currentVersion: '2.0.0',
        targetVersion: '2.1.0',
        progress: null,
        runtimeId: 'rt_mac_1',
        liveTabCount: 0,
        liveLeafCount: 0,
        support: snapshot.support,
        error: null
      },
      {
        ...transport,
        getUpdaterStatus: pollSpy,
        check: async () => ({
          appVersion: '2.0.0',
          runtimeId: 'rt_mac_1',
          support: snapshot.support,
          status: {
            state: 'not-available',
            userInitiated: true,
            delayedUpdate: {
              version: '2.1.0',
              releasedAt: new Date(NOW - DAY_MS).toISOString(),
              availableAt: new Date(NOW + 6 * DAY_MS).toISOString(),
              delayDays: 7
            }
          }
        })
      },
      () => undefined,
      { timing: { operationTimeoutMs: 5_000, reconnectTimeoutMs: 5_000, pollIntervalMs: 1 } }
    )
    expect(pollSpy).not.toHaveBeenCalled()
    expect(delayedResult.phase).toBe('failed')
    expect(delayedResult.error).toBe(REMOTE_UPDATE_POLICY_BLOCKED_CODE)
  })

  it('recovers hostPlatform via status.get on cold check and enforces policy on mobile-relayed updater calls', async () => {
    const approvals = createRemoteServerUpdateApprovalStore()
    const probedTargets: { tag: string; hostPlatform?: NodeJS.Platform }[] = []
    const coldGate = await enforceRemoteServerUpdaterPolicy({
      environment: { id: 'env_cold', runtimeId: 'rt_1' },
      method: 'updater.check',
      params: {},
      getPolicyContext: () => ({
        teamPolicy: { orgIds: ['org_a'], updateDelayDays: 7 },
        emergencyFloor: null,
        memberChannel: null,
        getUpdateDelayDays: () => 0
      }),
      getCachedStatus: () => null,
      readRuntimeStatus: async () => ({
        id: 'status.get',
        ok: true,
        result: runtimeStatus('2.0.0'),
        _meta: { runtimeId: 'rt_1' }
      }),
      readUpdaterSnapshot: vi.fn(),
      approvals,
      deps: {
        now: NOW,
        fetchFeedTags: async () => [datedTag('2.1.0', 10)],
        fetchOlderTags: async () => [],
        probeTagReadiness: async (tag, target) => {
          probedTargets.push({ tag, hostPlatform: target.hostPlatform })
          return { readiness: 'ready', daemonProtocolVersion: null }
        }
      }
    })
    expect(coldGate.kind).toBe('forward')
    expect(probedTargets).toEqual([{ tag: 'v2.1.0', hostPlatform: 'linux' }])

    // Mobile relay enforces desktop policy on relayed updater.check and updater.install frames.
    const phoneReplies: string[] = []
    const replies = new RelayedPhoneReplies(() => 1)
    replies.noteForwarded('req-1')
    replies.noteForwarded('req-2')
    const link = {
      abortController: new AbortController(),
      replies,
      phone: { reply: (text: string) => phoneReplies.push(text) }
    } as unknown as RelayLink
    const host = {
      environmentId: 'env_cold',
      fence: 'f',
      pairingRevision: 1
    } as MobileDesktopRelayHost
    const hosts = {
      enforceUpdaterPolicy: async (_host, method, params) =>
        method === 'updater.check'
          ? { kind: 'forward', params: { ...(params as object), targetTag: 'v2.1.0' } }
          : {
              kind: 'respond',
              response: {
                id: 'updater.install',
                ok: false,
                error: {
                  code: REMOTE_UPDATE_POLICY_BLOCKED_CODE,
                  message: REMOTE_UPDATE_POLICY_BLOCKED_CODE
                },
                _meta: { runtimeId: 'rt_1' }
              }
            }
    } as unknown as MobileDesktopRelayHosts

    const forwarded = await applyRelayedPhoneUpdaterPolicy(
      hosts,
      host,
      link,
      { id: 'req-1', method: 'updater.check' },
      JSON.stringify({ id: 'req-1', method: 'updater.check', params: {} }),
      () => true
    )
    expect(forwarded).not.toBeNull()
    expect(JSON.parse(forwarded!)).toMatchObject({ params: { targetTag: 'v2.1.0' } })

    const blocked = await applyRelayedPhoneUpdaterPolicy(
      hosts,
      host,
      link,
      { id: 'req-2', method: 'updater.install' },
      JSON.stringify({ id: 'req-2', method: 'updater.install' }),
      () => true
    )
    expect(blocked).toBeNull()
    expect(phoneReplies).toHaveLength(1)
    expect(JSON.parse(phoneReplies[0])).toMatchObject({
      id: 'req-2',
      ok: false,
      error: { code: REMOTE_UPDATE_POLICY_BLOCKED_CODE }
    })
  })

  it('revalidates downloaded version itself after desktop restart even when a newer release becomes eligible', async () => {
    const policyContext: RemoteServerUpdatePolicyContext = {
      teamPolicy: { orgIds: ['org_a'], updateChannel: 'stable', updateDelayDays: 7 },
      emergencyFloor: null,
      memberChannel: null,
      getUpdateDelayDays: () => 0
    }
    const depsWithNewerEligible = {
      now: NOW,
      fetchFeedTags: async () => [
        datedTag('2.2.0', 10),
        datedTag('2.1.0', 20),
        datedTag('2.0.0', 30)
      ],
      fetchOlderTags: async () => [],
      probeTagReadiness: READY
    }
    const depsWithYoung220 = {
      now: NOW,
      fetchFeedTags: async () => [datedTag('2.2.0', 1), datedTag('2.1.0', 10)],
      fetchOlderTags: async () => [],
      probeTagReadiness: READY
    }

    // Already-downloaded policy-compliant 2.1.0 still installs after desktop restart once 2.2.0 is also eligible.
    const allowedAfterNewerGate = await enforceRemoteServerUpdaterPolicy({
      environment: { id: 'env_resumed', runtimeId: 'rt_1' },
      method: 'updater.install',
      params: undefined,
      getPolicyContext: () => policyContext,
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
      approvals: createRemoteServerUpdateApprovalStore(),
      deps: depsWithNewerEligible
    })
    expect(allowedAfterNewerGate).toEqual({ kind: 'forward', params: undefined })

    // Downloaded version inside updateDelayDays (2.2.0, 1 day old) is still refused.
    const blockedByDelayGate = await enforceRemoteServerUpdaterPolicy({
      environment: { id: 'env_resumed', runtimeId: 'rt_1' },
      method: 'updater.install',
      params: undefined,
      getPolicyContext: () => policyContext,
      getCachedStatus: () => runtimeStatus('2.0.0'),
      readUpdaterSnapshot: async () => ({
        id: 'updater.getStatus',
        ok: true,
        result: {
          appVersion: '2.0.0',
          runtimeId: 'rt_1',
          support: HEADLESS_SUPPORT,
          status: { state: 'downloaded', version: '2.2.0' }
        },
        _meta: { runtimeId: 'rt_1' }
      }),
      approvals: createRemoteServerUpdateApprovalStore(),
      deps: depsWithYoung220
    })
    expect(blockedByDelayGate).toMatchObject({
      kind: 'respond',
      response: { ok: false, error: { code: REMOTE_UPDATE_POLICY_BLOCKED_CODE } }
    })

    // Downloaded version that violates a newly raised minimumVersion is refused.
    const blockedByMinimumGate = await enforceRemoteServerUpdaterPolicy({
      environment: { id: 'env_resumed', runtimeId: 'rt_1' },
      method: 'updater.install',
      params: undefined,
      getPolicyContext: () => ({
        ...policyContext,
        teamPolicy: { orgIds: ['org_a'], updateChannel: 'stable', minimumVersion: '2.2.0' }
      }),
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
      approvals: createRemoteServerUpdateApprovalStore(),
      deps: depsWithNewerEligible
    })
    expect(blockedByMinimumGate).toMatchObject({
      kind: 'respond',
      response: { ok: false, error: { code: REMOTE_UPDATE_POLICY_BLOCKED_CODE } }
    })
  })

  it('aborts relayed phone updater policy checks before discovery when the link ends', async () => {
    const phoneReplies: string[] = []
    let releaseStatus!: () => void
    const statusReady = new Promise<void>((resolve) => {
      releaseStatus = resolve
    })
    let policyReads = 0
    let feedReads = 0
    let current = true
    const abortController = new AbortController()
    const link = {
      abortController,
      replies: { text: (frame: string) => frame },
      phone: { reply: (frame: string) => phoneReplies.push(frame) }
    } as unknown as RelayLink
    const hosts = {
      enforceUpdaterPolicy: async (
        hostArg: { environmentId: string },
        method: 'updater.check' | 'updater.install',
        params: unknown,
        options?: { signal?: AbortSignal; isCurrent?: () => boolean }
      ) =>
        enforceRemoteServerUpdaterPolicy({
          environment: { id: hostArg.environmentId, runtimeId: 'rt_1' },
          method,
          params,
          isRetired: () => Boolean(options?.signal?.aborted) || options?.isCurrent?.() === false,
          getPolicyContext: () => {
            policyReads++
            return {
              teamPolicy: { orgIds: ['org_a'], updateChannel: 'stable' },
              emergencyFloor: null,
              memberChannel: null,
              getUpdateDelayDays: () => 0
            }
          },
          getCachedStatus: () => null,
          readRuntimeStatus: async () => {
            await statusReady
            return {
              id: 'status.get',
              ok: true,
              result: runtimeStatus('2.0.0'),
              _meta: { runtimeId: 'rt_1' }
            }
          },
          readUpdaterSnapshot: async () => {
            throw new Error('should not query snapshot')
          },
          approvals: createRemoteServerUpdateApprovalStore(),
          deps: {
            now: NOW,
            fetchFeedTags: async () => {
              feedReads++
              return [datedTag('2.1.0', 10)]
            },
            probeTagReadiness: READY
          }
        })
    } as unknown as MobileDesktopRelayHosts

    const pending = applyRelayedPhoneUpdaterPolicy(
      hosts,
      { environmentId: 'env_relayed_abort' } as MobileDesktopRelayHost,
      link,
      { id: 'req-abort', method: 'updater.check' },
      JSON.stringify({ id: 'req-abort', method: 'updater.check', params: {} }),
      () => current
    )
    current = false
    abortController.abort()
    releaseStatus()

    await expect(pending).resolves.toBeNull()
    expect(policyReads).toBe(0)
    expect(feedReads).toBe(0)
    expect(phoneReplies).toHaveLength(0)
  })
})
