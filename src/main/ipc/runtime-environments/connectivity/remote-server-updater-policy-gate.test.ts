import { describe, expect, it, vi } from 'vitest'
import {
  REMOTE_SERVER_UPDATE_CAPABILITY,
  REMOTE_SERVER_UPDATE_PINNED_CAPABILITY
} from '../../../../shared/remote-runtime/host-catalog/remote-server-update'
import type { RuntimeStatus } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { enforceRelayedUpdaterFrame } from '../../../runtime/mobile-desktop-relay/mobile-desktop-relay-hosts'
import { UpdaterRemoteStatus } from '../../../updater/lifecycle/updater-remote-status'
import { enforceRemoteServerUpdaterPolicy } from './remote-server-updater-policy-gate'

vi.mock('electron', () => ({
  app: { isPackaged: true, getVersion: () => '2.0.0' }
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
}

describe('enforceRemoteServerUpdaterPolicy', () => {
  it('pins updater.check to the policy-resolved targetTag and overwrites caller-supplied targetTag', async () => {
    const decision = await enforceRemoteServerUpdaterPolicy({
      method: 'updater.check',
      params: { targetTag: 'v9.9.9' },
      runtimeId: 'rt_host',
      getPolicyContext: () => ({
        teamPolicy: { orgIds: ['org'], updateDelayDays: 7 },
        emergencyFloor: null,
        memberChannel: null,
        getUpdateDelayDays: () => 0
      }),
      getHostStatus: async () => hostStatus(),
      resolveTarget: async () => ({ kind: 'target', targetTag: 'v2.1.0', delayedUpdate: null })
    })
    expect(decision).toEqual({ kind: 'forward', params: { targetTag: 'v2.1.0' } })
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
    expect(legacy).toEqual({ kind: 'forward', params: { includePrerelease: true } })
  })

  it('enforces disableUpdates on both updater.check and updater.install', async () => {
    for (const method of ['updater.check', 'updater.install'] as const) {
      const decision = await enforceRemoteServerUpdaterPolicy({
        method,
        params: method === 'updater.install' ? { expectedVersion: '2.1.0' } : {},
        runtimeId: 'rt_host',
        getPolicyContext: () => ({
          teamPolicy: { orgIds: ['org'], disableUpdates: true },
          emergencyFloor: null,
          memberChannel: null,
          getUpdateDelayDays: () => 0
        }),
        getHostStatus: async () => hostStatus()
      })
      expect(decision.kind).toBe('respond')
      if (decision.kind === 'respond' && !decision.response.ok) {
        expect(decision.response.error.code).toBe('remote_update_policy_blocked')
      }
    }
  })

  it('host atomically refuses updater.install when a second client replaced the downloaded version', async () => {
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
      getHostStatus: async () => hostStatus()
    })
    expect(decision).toEqual({ kind: 'forward', params: { expectedVersion: '2.1.0' } })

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
  })
})

describe('enforceRelayedUpdaterFrame', () => {
  it('rewrites relayed updater.check params and replies directly on refusal with zero relay-side state', async () => {
    const replies: string[] = []
    const link = {
      abortController: new AbortController(),
      replies: { text: (raw: string) => raw }
    } as never
    const phone = { reply: (frame: string) => replies.push(frame) }
    const host = { environmentId: 'env_1', fence: '1\0rt_host', pairing: {} as never }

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
  })
})
