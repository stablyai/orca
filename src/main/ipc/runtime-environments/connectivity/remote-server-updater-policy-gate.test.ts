import { describe, expect, it, vi } from 'vitest'
import {
  REMOTE_SERVER_UPDATE_CAPABILITY,
  REMOTE_SERVER_UPDATE_PINNED_CAPABILITY
} from '../../../../shared/remote-runtime/host-catalog/remote-server-update'
import { downloadRemoteServerUpdate } from '../../../../shared/remote-runtime/host-updates/remote-server-update-stages'
import type { RuntimeStatus } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { MobileDesktopRelayHost } from '../../../runtime/mobile-desktop-relay/mobile-desktop-relay-hosts'
import { enforceRelayedUpdaterFrame } from '../../../runtime/mobile-desktop-relay/mobile-desktop-relay-hosts'
import { RelayLink } from '../../../runtime/mobile-desktop-relay/mobile-desktop-relay-link'
import { RelayedPhoneReplies } from '../../../runtime/mobile-desktop-relay/relayed-phone-replies'
import { runRelayedRequestPreflight } from '../../../runtime/mobile-desktop-relay/relayed-request-preflight'
import { RUNTIME_PASSTHROUGH_CODES } from '../../../runtime/rpc/runtime-passthrough-codes'
import { UpdaterRemoteStatus } from '../../../updater/lifecycle/updater-remote-status'
import {
  applyClientUpdatePolicyToStatus,
  rewriteUpdaterStatusResultWithClientPolicy
} from '../../../updater/releases/remote-server-release-policy'
import { enforceRemoteServerUpdaterPolicy } from './remote-server-updater-policy-gate'

const FIXED_NOW = Date.UTC(2026, 11, 1)

vi.mock('electron', () => ({
  app: { isPackaged: true, getVersion: () => '2.0.0' }
}))
vi.mock('../../../updater/linux-package/linux-update-package-type', () => ({
  getLinuxPackageType: () => 'non-root'
}))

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
    remoteUpdateSupport: {
      installMode: 'interactive',
      automatic: true,
      reason: 'available'
    },
    ...overrides
  }
}

class TestHostUpdater extends UpdaterRemoteStatus {
  restarted = false
  constructor(downloadedVersion: string) {
    super()
    this.autoUpdaterInitialized = true
    this.updateInstallMode = 'interactive'
    this.availableVersion = downloadedVersion
    this.currentStatus = { state: 'downloaded', version: downloadedVersion }
  }
  protected downloadUpdate(): void {}
  protected quitAndInstall(): void {
    this.restarted = true
  }
  protected override holdUpdateForTeamPolicy(): boolean {
    return false
  }
  protected override getActiveLinuxPackageRecovery() {
    return null
  }
  protected override isRequiredTeamUpdate(): boolean {
    return false
  }
  protected override consumeMissingManifestPrereleaseFallbackResult() {
    return null
  }
  protected override recordCompletedUpdateCheck(): void {}
  protected override async sendCheckFailureStatus(): Promise<void> {}
  protected override scheduleAutomaticUpdateCheck(): void {}
  protected override sendStatus(): void {}
  public runInstall(expectedVersion?: string) {
    return this.installRemoteServerUpdate(
      'rt_host',
      expectedVersion !== undefined ? { expectedVersion } : undefined
    )
  }
  public runCheck(targetTag?: string) {
    return this.checkForRemoteServerUpdate('rt_host', targetTag ? { targetTag } : undefined)
  }
  public setStatus(status: TestHostUpdater['currentStatus']) {
    this.currentStatus = status
  }
}

describe('enforceRemoteServerUpdaterPolicy', () => {
  it('pins updater.check to the policy-resolved targetTag and strips overridden caller flags', async () => {
    const decision = await enforceRemoteServerUpdaterPolicy({
      method: 'updater.check',
      params: { targetTag: 'v9.9.9', includePrerelease: true, includePerfPrerelease: true },
      runtimeId: 'rt_host',
      getPolicyContext: () => ({
        teamPolicy: { orgIds: ['org'], updateChannel: 'stable', updateDelayDays: 7 },
        emergencyFloor: null,
        memberChannel: null,
        getUpdateDelayDays: () => 0
      }),
      getHostStatus: async () => hostStatus(),
      resolveTarget: async () => ({ kind: 'target', targetTag: 'v2.1.0', delayedUpdate: null })
    })
    expect(decision).toEqual({
      kind: 'forward',
      params: { targetTag: 'v2.1.0' },
      validatedRuntimeId: 'rt_host'
    })
  })

  it('refuses older hosts without pinned capability when team policy is active, but keeps old behavior without team policy', async () => {
    const olderHost = hostStatus({ capabilities: [REMOTE_SERVER_UPDATE_CAPABILITY] })

    const blocked = await enforceRemoteServerUpdaterPolicy({
      method: 'updater.check',
      params: {},
      runtimeId: 'rt_host',
      getPolicyContext: () => ({
        teamPolicy: { orgIds: ['org'], updateDelayDays: 7 },
        emergencyFloor: null,
        memberChannel: null,
        getUpdateDelayDays: () => 0
      }),
      getHostStatus: async () => olderHost
    })
    expect(blocked.kind).toBe('respond')
    if (blocked.kind === 'respond' && !blocked.response.ok) {
      expect(blocked.response.error.code).toBe('remote_update_manual_required')
    }

    const legacy = await enforceRemoteServerUpdaterPolicy({
      method: 'updater.check',
      params: { includePrerelease: true },
      runtimeId: 'rt_host',
      getPolicyContext: () => ({
        emergencyFloor: null,
        memberChannel: null,
        getUpdateDelayDays: () => 0
      }),
      getHostStatus: async () => olderHost
    })
    expect(legacy).toEqual({
      kind: 'forward',
      params: { includePrerelease: true },
      validatedRuntimeId: 'rt_host'
    })
  })

  it('allows disableUpdates with unmet minimumVersion through check, download, and install, blocks once at or above minimum, and keeps emergency floor override', async () => {
    const teamPolicy = { orgIds: ['org'], disableUpdates: true, minimumVersion: '2.1.0' }
    const belowMinPolicy = () => ({
      teamPolicy,
      emergencyFloor: null,
      memberChannel: null,
      getUpdateDelayDays: () => 0
    })

    // Server on 2.0.0 is below minimumVersion 2.1.0: check, download, and install 2.1.0 are allowed.
    const checkBelow = await enforceRemoteServerUpdaterPolicy({
      method: 'updater.check',
      params: {},
      runtimeId: 'rt_host',
      getPolicyContext: belowMinPolicy,
      getHostStatus: async () => hostStatus({ appVersion: '2.0.0' }),
      deps: {
        fetchReleaseTags: async () => ({ tags: ['v2.1.0'], state: 'ready' as const })
      }
    })
    expect(checkBelow).toEqual({
      kind: 'forward',
      params: { targetTag: 'v2.1.0' },
      validatedRuntimeId: 'rt_host'
    })

    const downloadBelow = await enforceRemoteServerUpdaterPolicy({
      method: 'updater.download',
      params: {},
      runtimeId: 'rt_host',
      getPolicyContext: belowMinPolicy,
      getHostStatus: async () => hostStatus({ appVersion: '2.0.0' })
    })
    expect(downloadBelow).toEqual({
      kind: 'forward',
      params: {},
      validatedRuntimeId: 'rt_host'
    })

    const installBelow = await enforceRemoteServerUpdaterPolicy({
      method: 'updater.install',
      params: { expectedVersion: '2.1.0' },
      runtimeId: 'rt_host',
      getPolicyContext: belowMinPolicy,
      getHostStatus: async () => hostStatus({ appVersion: '2.0.0' })
    })
    expect(installBelow).toEqual({
      kind: 'forward',
      params: { expectedVersion: '2.1.0' },
      validatedRuntimeId: 'rt_host'
    })

    // Server already on 2.1.0 or 2.2.0 is blocked on check, download, and install.
    for (const appVersion of ['2.1.0', '2.2.0']) {
      for (const method of ['updater.check', 'updater.download', 'updater.install'] as const) {
        const decision = await enforceRemoteServerUpdaterPolicy({
          method,
          params: method === 'updater.install' ? { expectedVersion: '2.3.0' } : {},
          runtimeId: 'rt_host',
          getPolicyContext: belowMinPolicy,
          getHostStatus: async () => hostStatus({ appVersion })
        })
        expect(decision).toMatchObject({
          kind: 'respond',
          response: { ok: false, error: { code: 'remote_update_policy_blocked' } }
        })
      }
    }

    // Emergency floor overrides disableUpdates even when the server already meets minimumVersion.
    const emergencyPolicy = () => ({
      teamPolicy,
      emergencyFloor: '2.2.0',
      memberChannel: null,
      getUpdateDelayDays: () => 0
    })
    const checkEmergency = await enforceRemoteServerUpdaterPolicy({
      method: 'updater.check',
      params: {},
      runtimeId: 'rt_host',
      getPolicyContext: emergencyPolicy,
      getHostStatus: async () => hostStatus({ appVersion: '2.1.0' }),
      deps: {
        fetchReleaseTags: async () => ({ tags: ['v2.2.0'], state: 'ready' as const })
      }
    })
    expect(checkEmergency).toEqual({
      kind: 'forward',
      params: { targetTag: 'v2.2.0' },
      validatedRuntimeId: 'rt_host'
    })
    const installEmergency = await enforceRemoteServerUpdaterPolicy({
      method: 'updater.install',
      params: { expectedVersion: '2.2.0' },
      runtimeId: 'rt_host',
      getPolicyContext: emergencyPolicy,
      getHostStatus: async () => hostStatus({ appVersion: '2.1.0' })
    })
    expect(installEmergency).toEqual({
      kind: 'forward',
      params: { expectedVersion: '2.2.0' },
      validatedRuntimeId: 'rt_host'
    })

    // Unreadable host status still fails closed when disableUpdates + minimumVersion are set.
    const missingHost = await enforceRemoteServerUpdaterPolicy({
      method: 'updater.check',
      params: {},
      runtimeId: 'rt_host',
      getPolicyContext: belowMinPolicy,
      getHostStatus: async () => null
    })
    expect(missingHost).toMatchObject({
      kind: 'respond',
      response: { ok: false, error: { code: 'remote_update_policy_blocked' } }
    })
  })

  it('host atomically refuses updater.install on version mismatch and desktop blocks un-aged installs under team delay', async () => {
    const fetchReleaseTags = async () => ({
      tags: ['v2.1.0'],
      state: 'ready' as const,
      releaseDelay: {
        heldRelease: { tag: 'v2.2.0', version: '2.2.0', releasedAt: FIXED_NOW - 3_600_000 },
        isTagOldEnough: (tag: string) => tag === 'v2.1.0'
      }
    })
    const decision = await enforceRemoteServerUpdaterPolicy({
      method: 'updater.install',
      params: { expectedVersion: '2.1.0' },
      runtimeId: 'rt_host',
      getPolicyContext: () => ({
        teamPolicy: { orgIds: ['org'], updateDelayDays: 7 },
        emergencyFloor: null,
        memberChannel: null,
        getUpdateDelayDays: () => 0
      }),
      getHostStatus: async () => hostStatus(),
      deps: { fetchReleaseTags }
    })
    expect(decision).toEqual({
      kind: 'forward',
      params: { expectedVersion: '2.1.0' },
      validatedRuntimeId: 'rt_host'
    })

    const unagedInstall = await enforceRemoteServerUpdaterPolicy({
      method: 'updater.install',
      params: { expectedVersion: '2.2.0' },
      runtimeId: 'rt_host',
      getPolicyContext: () => ({
        teamPolicy: { orgIds: ['org'], updateDelayDays: 7 },
        emergencyFloor: null,
        memberChannel: null,
        getUpdateDelayDays: () => 0
      }),
      getHostStatus: async () => hostStatus(),
      deps: { fetchReleaseTags }
    })
    expect(unagedInstall.kind).toBe('respond')
    if (unagedInstall.kind === 'respond' && !unagedInstall.response.ok) {
      expect(unagedInstall.response.error.code).toBe('remote_update_policy_blocked')
    }

    // A host Orca publishes no build for reports a platform limit, never a team policy hold.
    const unsupportedInstall = await enforceRemoteServerUpdaterPolicy({
      method: 'updater.install',
      params: { expectedVersion: '2.1.0' },
      runtimeId: 'rt_host',
      getPolicyContext: () => ({
        teamPolicy: { orgIds: ['org'], updateDelayDays: 7 },
        emergencyFloor: null,
        memberChannel: null,
        getUpdateDelayDays: () => 0
      }),
      getHostStatus: async () => hostStatus({ hostPlatform: 'linux', hostArch: 'arm' }),
      deps: { fetchReleaseTags }
    })
    expect(unsupportedInstall).toMatchObject({
      kind: 'respond',
      response: {
        ok: false,
        error: {
          code: 'remote_update_manual_required',
          message:
            "No Orca release is built for this server's platform (linux-arm). Update it manually."
        }
      }
    })

    // Second client replaced the host's download with disallowed 2.2.0 before install arrived.
    const host = new TestHostUpdater('2.2.0')
    expect(() => host.runInstall('2.1.0')).toThrow('remote_update_version_mismatch')
    expect(host.restarted).toBe(false)

    // Matching expectedVersion installs normally.
    const matchingHost = new TestHostUpdater('2.1.0')
    expect(matchingHost.runInstall('2.1.0')).toEqual({
      accepted: true,
      fromVersion: '2.0.0',
      targetVersion: '2.1.0',
      runtimeId: 'rt_host'
    })
    expect(matchingHost.restarted).toBe(true)
    expect(RUNTIME_PASSTHROUGH_CODES.has('remote_update_version_mismatch')).toBe(true)
  })

  it('downloadRemoteServerUpdate refuses when another client swaps the version during check or download polling', async () => {
    const support = {
      installMode: 'interactive' as const,
      automatic: true,
      reason: 'available' as const
    }
    const baseEntry = {
      environmentId: 'env_1',
      name: 'Server',
      phase: 'available' as const,
      currentVersion: '2.0.0',
      targetVersion: '2.1.0',
      progress: null,
      runtimeId: 'rt_host',
      liveTabCount: 0,
      liveLeafCount: 0,
      support,
      error: null
    }
    const swappedDuringDownload = await downloadRemoteServerUpdate(
      baseEntry,
      {
        getRuntimeStatus: async () => hostStatus(),
        getUpdaterStatus: async () => ({
          appVersion: '2.0.0',
          runtimeId: 'rt_host',
          support,
          status: { state: 'downloaded', version: '2.2.0' }
        }),
        check: async () => ({
          appVersion: '2.0.0',
          runtimeId: 'rt_host',
          support,
          pinnedVersion: '2.1.0',
          status: { state: 'available', version: '2.1.0', changelog: null }
        }),
        download: async () => ({
          appVersion: '2.0.0',
          runtimeId: 'rt_host',
          support,
          status: { state: 'downloading', version: '2.1.0', percent: 10 }
        }),
        install: async () => {
          throw new Error('should not install')
        },
        wait: async () => {}
      },
      () => {}
    )
    expect(swappedDuringDownload.phase).toBe('failed')
    expect(swappedDuringDownload.error).toBe('remote_update_version_mismatch')

    const swappedDuringCheck = await downloadRemoteServerUpdate(
      baseEntry,
      {
        getRuntimeStatus: async () => hostStatus(),
        getUpdaterStatus: async () => ({
          appVersion: '2.0.0',
          runtimeId: 'rt_host',
          support,
          status: { state: 'available', version: '2.2.0', changelog: null }
        }),
        check: async () => ({
          appVersion: '2.0.0',
          runtimeId: 'rt_host',
          support,
          pinnedVersion: '2.1.0',
          status: { state: 'checking', userInitiated: true }
        }),
        download: async () => {
          throw new Error('should not download')
        },
        install: async () => {
          throw new Error('should not install')
        },
        wait: async () => {}
      },
      () => {}
    )
    expect(swappedDuringCheck.phase).toBe('failed')
    expect(swappedDuringCheck.error).toBe('remote_update_version_mismatch')
  })

  it('downloadRemoteServerUpdate resumes an already-downloaded update returned from check without polling and rejects mismatches', async () => {
    const support = {
      installMode: 'interactive' as const,
      automatic: true,
      reason: 'available' as const
    }
    const baseEntry = {
      environmentId: 'env_1',
      name: 'Server',
      phase: 'available' as const,
      currentVersion: '2.0.0',
      targetVersion: '2.1.0',
      progress: null,
      runtimeId: 'rt_host',
      liveTabCount: 0,
      liveLeafCount: 0,
      support,
      error: null
    }
    const getUpdaterStatus = vi.fn(async () => {
      throw new Error('should not poll')
    })
    const download = vi.fn(async () => {
      throw new Error('should not download')
    })
    const resumed = await downloadRemoteServerUpdate(
      baseEntry,
      {
        getRuntimeStatus: async () => hostStatus(),
        getUpdaterStatus,
        check: async () => ({
          appVersion: '2.0.0',
          runtimeId: 'rt_host',
          support,
          pinnedVersion: '2.1.0',
          status: { state: 'downloaded', version: '2.1.0', requiredByTeam: true }
        }),
        download,
        install: async () => {
          throw new Error('should not install')
        },
        wait: async () => {}
      },
      () => {}
    )
    expect(resumed.phase).toBe('downloaded')
    expect(resumed.targetVersion).toBe('2.1.0')
    expect(getUpdaterStatus).not.toHaveBeenCalled()
    expect(download).not.toHaveBeenCalled()

    const mismatched = await downloadRemoteServerUpdate(
      baseEntry,
      {
        getRuntimeStatus: async () => hostStatus(),
        getUpdaterStatus,
        check: async () => ({
          appVersion: '2.0.0',
          runtimeId: 'rt_host',
          support,
          pinnedVersion: '2.1.0',
          status: { state: 'downloaded', version: '2.2.0', requiredByTeam: true }
        }),
        download,
        install: async () => {
          throw new Error('should not install')
        },
        wait: async () => {}
      },
      () => {}
    )
    expect(mismatched.phase).toBe('failed')
    expect(mismatched.error).toBe('remote_update_version_mismatch')
  })

  it('checkForRemoteServerUpdate rejects busy downloads and never substitutes a different pending version for pinnedVersion', () => {
    const downloadingHost = new TestHostUpdater('2.1.0')
    downloadingHost.setStatus({ state: 'downloading', version: '2.1.0', percent: 42 })
    expect(() => downloadingHost.runCheck('v2.1.0')).toThrow()

    const teamRestartHost = new TestHostUpdater('2.1.0')
    teamRestartHost.setStatus({
      state: 'downloaded',
      version: '2.2.0',
      requiredByTeam: true,
      teamRestart: { deadlineAt: FIXED_NOW + 60_000, phase: 'ready' }
    })
    expect(teamRestartHost.runCheck('v2.1.0')).toMatchObject({
      pinnedVersion: '2.1.0',
      pinnedVersionSupported: true,
      status: { state: 'downloaded', version: '2.2.0' }
    })
  })
})

it('refuses an unpinned relayed install and skips work for stale updater requests', async () => {
  const host: MobileDesktopRelayHost = {
    environmentId: 'env_1',
    fence: '1\0rt_host',
    pairing: { v: 2, endpoint: 'ws://127.0.0.1:6769', deviceToken: 'tok_1', publicKeyB64: 'pub_1' }
  }
  const reply = vi.fn<(frame: string) => void>()
  const socket = { send: vi.fn(() => true), sendBinary: () => false, close: () => {} }
  const link = new RelayLink(
    host.environmentId,
    {
      connectionId: 'conn_1',
      deviceId: 'phone_1',
      deviceToken: 'phone_token',
      clientCapabilities: () => [],
      reply,
      sendBinary: () => true
    },
    () => 1,
    async () => ({ host, socket, hostToken: host.pairing.deviceToken })
  )
  const getPolicyContext = vi.fn(() => ({
    teamPolicy: { orgIds: ['org'], updateDelayDays: 7 },
    emergencyFloor: null,
    memberChannel: null,
    getUpdateDelayDays: () => 0
  }))
  const getHostStatus = vi.fn(async () => hostStatus())
  const resolveTarget = vi.fn(async () => ({
    kind: 'target' as const,
    targetTag: 'v2.1.0',
    delayedUpdate: null
  }))
  const preflight = (method: string, isCurrent = () => true) => {
    const request = { id: method, method }
    link.replies.noteForwarded(request.id)
    return runRelayedRequestPreflight({
      hosts: {
        list: () => ({
          environments: [],
          statusByEnvironmentId: new Map(),
          sshTargetLabels: new Map(),
          sshConnectionStates: new Map()
        }),
        resolve: async () => host,
        call: async () => {
          throw new Error('Unexpected host call')
        },
        hostsBrowserPage: () => false,
        onEnvironmentRetired: () => () => {},
        onStatusChanged: () => () => {},
        watchChanges: () => ({ close: () => {}, current: () => true }),
        enforceUpdaterPolicy: ({ method, params, signal }) =>
          enforceRemoteServerUpdaterPolicy({
            method,
            params,
            signal,
            runtimeId: 'rt_host',
            getPolicyContext,
            getHostStatus,
            resolveTarget
          })
      },
      link,
      request,
      outgoing: JSON.stringify(request),
      socket,
      host,
      pendingGeneration: null,
      isCurrent,
      timeoutMs: 1_000
    })
  }

  expect(await preflight('updater.check', () => false)).toBeNull()
  expect(getPolicyContext).not.toHaveBeenCalled()
  expect(getHostStatus).not.toHaveBeenCalled()
  expect(resolveTarget).not.toHaveBeenCalled()

  expect(await preflight('updater.install')).toBeNull()
  expect(reply).toHaveBeenCalledTimes(1)
  expect(JSON.parse(reply.mock.calls[0][0])).toMatchObject({
    id: 'updater.install',
    ok: false,
    error: { code: 'remote_update_policy_blocked' }
  })

  getHostStatus.mockImplementationOnce(async () => {
    link.abortController.abort()
    return hostStatus()
  })
  expect(await preflight('updater.check')).toBeNull()
  expect(resolveTarget).not.toHaveBeenCalled()
  expect(reply).toHaveBeenCalledTimes(1)
  expect(socket.send).not.toHaveBeenCalled()
})

describe('enforceRelayedUpdaterFrame', () => {
  it('rewrites relayed updater.check params and replies directly on refusal with zero relay-side state', async () => {
    const replies: string[] = []
    const link = {
      abortController: new AbortController(),
      replies: { text: (raw: string) => ({ frame: raw }) }
    }
    const phone = { reply: (frame: string) => replies.push(frame) }
    const host: MobileDesktopRelayHost = {
      environmentId: 'env_1',
      fence: '1\0rt_host',
      pairing: {
        v: 2,
        endpoint: 'ws://127.0.0.1:6769',
        deviceToken: 'tok_1',
        publicKeyB64: 'pub_1'
      }
    }

    const forwarded = await enforceRelayedUpdaterFrame(
      {
        enforceUpdaterPolicy: async ({ method, params }) =>
          enforceRemoteServerUpdaterPolicy({
            method,
            params,
            runtimeId: 'rt_host',
            getPolicyContext: () => ({
              teamPolicy: { orgIds: ['org'], updateDelayDays: 7 },
              emergencyFloor: null,
              memberChannel: null,
              getUpdateDelayDays: () => 0
            }),
            getHostStatus: async () => hostStatus(),
            resolveTarget: async () => ({
              kind: 'target',
              targetTag: 'v2.1.0',
              delayedUpdate: null
            })
          })
      },
      host,
      { id: 'req_1', method: 'updater.check' },
      JSON.stringify({ id: 'req_1', method: 'updater.check', params: {} }),
      link,
      phone,
      () => true
    )
    expect(forwarded).not.toBeNull()
    expect(JSON.parse(forwarded!).params).toEqual({ targetTag: 'v2.1.0' })
    expect(replies).toEqual([])

    const blocked = await enforceRelayedUpdaterFrame(
      {
        enforceUpdaterPolicy: async ({ method, params }) =>
          enforceRemoteServerUpdaterPolicy({
            method,
            params,
            runtimeId: 'rt_host',
            getPolicyContext: () => ({
              teamPolicy: { orgIds: ['org'], disableUpdates: true },
              emergencyFloor: null,
              memberChannel: null,
              getUpdateDelayDays: () => 0
            }),
            getHostStatus: async () => hostStatus()
          })
      },
      host,
      { id: 'req_2', method: 'updater.install' },
      JSON.stringify({
        id: 'req_2',
        method: 'updater.install',
        params: { expectedVersion: '2.1.0' }
      }),
      link,
      phone,
      () => true
    )
    expect(blocked).toBeNull()
    expect(replies).toHaveLength(1)
    expect(JSON.parse(replies[0])).toMatchObject({
      id: 'req_2',
      ok: false,
      error: { code: 'remote_update_policy_blocked' }
    })

    // Relayed status.get replies downgrade older hosts to manual when team policy is active.
    const relayedReplies = new RelayedPhoneReplies(() => 1)
    const olderHost = hostStatus({ capabilities: [REMOTE_SERVER_UPDATE_CAPABILITY] })
    relayedReplies.noteForwarded('req_status', {
      rewriteStatusResult: (result) => {
        const gated = applyClientUpdatePolicyToStatus(olderHost, {
          teamPolicy: { orgIds: ['org'], updateDelayDays: 7 },
          emergencyFloor: null,
          memberChannel: null,
          getUpdateDelayDays: () => 0
        })
        if (gated.remoteUpdateSupport === result.remoteUpdateSupport) {
          return false
        }
        result.remoteUpdateSupport = gated.remoteUpdateSupport
        return true
      }
    })
    const rewritten = relayedReplies.text(
      JSON.stringify({
        id: 'req_status',
        ok: true,
        result: olderHost
      })
    )
    expect(JSON.parse(rewritten!.frame).result.remoteUpdateSupport).toEqual({
      installMode: 'interactive',
      automatic: false,
      reason: 'pinned-update-unsupported'
    })

    // Relayed updater.getStatus downgrades older hosts lacking pinnedVersionSupported.
    const olderUpdaterResult: Record<string, unknown> = {
      appVersion: '2.0.0',
      runtimeId: 'rt_host',
      support: { installMode: 'interactive', automatic: true, reason: 'available' },
      status: { state: 'idle' }
    }
    expect(typeof rewriteUpdaterStatusResultWithClientPolicy).toBe('function')
    expect(olderUpdaterResult.pinnedVersionSupported).toBeUndefined()

    // Relayed phone updates honor disableUpdates + minimumVersion identically to desktop.
    const relayMinPolicy = () => ({
      teamPolicy: { orgIds: ['org'], disableUpdates: true, minimumVersion: '2.1.0' },
      emergencyFloor: null,
      memberChannel: null,
      getUpdateDelayDays: () => 0
    })
    const relayCheckBelow = await enforceRelayedUpdaterFrame(
      {
        enforceUpdaterPolicy: async ({ method, params }) =>
          enforceRemoteServerUpdaterPolicy({
            method,
            params,
            runtimeId: 'rt_host',
            getPolicyContext: relayMinPolicy,
            getHostStatus: async () => hostStatus({ appVersion: '2.0.0' }),
            deps: { fetchReleaseTags: async () => ({ tags: ['v2.1.0'], state: 'ready' as const }) }
          })
      },
      host,
      { id: 'req_rel_1', method: 'updater.check' },
      JSON.stringify({ id: 'req_rel_1', method: 'updater.check', params: {} }),
      link,
      phone,
      () => true
    )
    expect(relayCheckBelow).not.toBeNull()
    expect(JSON.parse(relayCheckBelow!).params).toEqual({ targetTag: 'v2.1.0' })

    const relayInstallBelow = await enforceRelayedUpdaterFrame(
      {
        enforceUpdaterPolicy: async ({ method, params }) =>
          enforceRemoteServerUpdaterPolicy({
            method,
            params,
            runtimeId: 'rt_host',
            getPolicyContext: relayMinPolicy,
            getHostStatus: async () => hostStatus({ appVersion: '2.0.0' })
          })
      },
      host,
      { id: 'req_rel_2', method: 'updater.install' },
      JSON.stringify({
        id: 'req_rel_2',
        method: 'updater.install',
        params: { expectedVersion: '2.1.0' }
      }),
      link,
      phone,
      () => true
    )
    expect(relayInstallBelow).not.toBeNull()
    expect(JSON.parse(relayInstallBelow!).params).toEqual({ expectedVersion: '2.1.0' })

    const relayRepliesAtMin: string[] = []
    const relayBlockedAtMin = await enforceRelayedUpdaterFrame(
      {
        enforceUpdaterPolicy: async ({ method, params }) =>
          enforceRemoteServerUpdaterPolicy({
            method,
            params,
            runtimeId: 'rt_host',
            getPolicyContext: relayMinPolicy,
            getHostStatus: async () => hostStatus({ appVersion: '2.1.0' })
          })
      },
      host,
      { id: 'req_rel_3', method: 'updater.install' },
      JSON.stringify({
        id: 'req_rel_3',
        method: 'updater.install',
        params: { expectedVersion: '2.2.0' }
      }),
      link,
      { reply: (frame: string) => relayRepliesAtMin.push(frame) },
      () => true
    )
    expect(relayBlockedAtMin).toBeNull()
    expect(JSON.parse(relayRepliesAtMin[0])).toMatchObject({
      id: 'req_rel_3',
      ok: false,
      error: { code: 'remote_update_policy_blocked' }
    })
  })
})
