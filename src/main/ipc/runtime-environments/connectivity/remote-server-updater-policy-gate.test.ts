import { describe, expect, it, vi } from 'vitest'
import {
  REMOTE_SERVER_UPDATE_CAPABILITY,
  REMOTE_SERVER_UPDATE_PINNED_CAPABILITY
} from '../../../../shared/remote-runtime/host-catalog/remote-server-update'
import { downloadRemoteServerUpdate } from '../../../../shared/remote-runtime/host-updates/remote-server-update-stages'
import type { RuntimeStatus } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { RUNTIME_PASSTHROUGH_CODES } from '../../../runtime/rpc/runtime-passthrough-codes'
import { RemoteServerUpdates } from '../../../updater/lifecycle/remote-server-updates'
import { createUpdaterCollaborators } from '../../../updater/updater-collaborators'
import { enforceRemoteServerUpdaterPolicy } from './remote-server-updater-policy-gate'

const FIXED_NOW = Date.UTC(2026, 11, 1)

vi.mock('electron', () => ({
  app: { isPackaged: true, getVersion: () => '2.0.0' }
}))
vi.mock('../../../updater/linux-package/linux-update-package-type', () => ({
  getLinuxPackageType: () => 'non-root'
}))
// The host under test self-updates; a Linux runner has no $APPIMAGE of its own.
vi.mock('../../../updater/linux-package/appimage-runtime-identity', () => ({
  hasAppImagePathEnvironment: () => true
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

function hostWithDownload(version: string) {
  const updater = createUpdaterCollaborators()
  updater.available.version = version
  updater.status.send({ state: 'downloaded', version })
  const requestRestart = vi.spyOn(updater.installs, 'request').mockReturnValue({ accepted: true })
  return {
    remote: new RemoteServerUpdates({ ...updater, isUpdaterReady: () => true }),
    requestRestart
  }
}

describe('enforceRemoteServerUpdaterPolicy', () => {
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

    // Second client replaced the host's download with disallowed 2.2.0 before install arrived.
    const host = hostWithDownload('2.2.0')
    expect(() => host.remote.install('rt_host', { expectedVersion: '2.1.0' })).toThrow(
      'remote_update_version_mismatch'
    )
    expect(host.requestRestart).not.toHaveBeenCalled()

    // Matching expectedVersion installs normally.
    const matchingHost = hostWithDownload('2.1.0')
    expect(matchingHost.remote.install('rt_host', { expectedVersion: '2.1.0' })).toEqual({
      accepted: true,
      fromVersion: '2.0.0',
      targetVersion: '2.1.0',
      runtimeId: 'rt_host'
    })
    expect(matchingHost.requestRestart).toHaveBeenCalledOnce()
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
})
