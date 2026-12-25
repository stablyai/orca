import { describe, expect, it, vi } from 'vitest'

const { netRequestMock, mainHttpFetchMock } = vi.hoisted(() => ({
  netRequestMock: vi.fn(),
  mainHttpFetchMock: vi.fn()
}))
vi.mock('electron', () => ({ net: { request: netRequestMock } }))
vi.mock('../../network/http-client', () => ({
  getMainHttpClient: () => ({ fetch: mainHttpFetchMock, proxySession: () => null })
}))
vi.mock('./updater-release-api-token', () => ({
  resolveReleaseApiToken: async () => null,
  rejectReleaseApiToken: () => {}
}))
import {
  resolveRemoteServerReleaseTarget,
  validatePinnedInstallPolicy,
  type RemoteServerPolicyContext
} from './remote-server-release-policy'
import { validateRemoteServerReleaseTarget } from './remote-server-release-target'

describe('resolveRemoteServerReleaseTarget', () => {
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
})

describe('validateRemoteServerReleaseTarget', () => {
  it('refuses malformed tags and tags with no server build before any probe', async () => {
    const validate = (tag: string) =>
      validateRemoteServerReleaseTarget(
        tag,
        { currentVersion: '1.4.300' },
        {},
        { emergencyFloor: null, memberChannel: null, getUpdateDelayDays: null }
      )
    const refused = { kind: 'refused', code: 'remote_update_requested_version_unavailable' }

    expect(await validate('vvv1.4.316')).toEqual(refused)
    expect(await validate('v1.4.316-hourly.202612181100')).toEqual(refused)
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
