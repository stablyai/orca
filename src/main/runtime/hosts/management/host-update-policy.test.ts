import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ManagedUpdatePolicy } from '../../../../shared/orca-profiles/orca-managed-policy'
import { downloadRemoteServerUpdate } from '../../../../shared/remote-runtime/host-updates/remote-server-update-stages'
import {
  resetManagedPolicyStateForTests,
  setManagedPolicyStateForTests
} from '../../../orca-profiles/managed-policy/managed-policy-state'
import { RUNTIME_PASSTHROUGH_CODES } from '../../rpc/runtime-passthrough-codes'
import {
  assertHostUpdateAllowed,
  REMOTE_UPDATE_SERVER_POLICY_BLOCKED_CODE,
  type HostUpdatePolicyFetch
} from './host-update-policy'
import {
  checkRemoteServerUpdater,
  configureRemoteServerUpdater,
  downloadRemoteServerUpdater,
  getRemoteServerUpdaterSnapshot,
  installRemoteServerUpdater
} from './remote-server-updater'

const NOW_MS = Date.parse('2026-12-07T00:00:00.000Z')
const DAY_MS = 24 * 60 * 60 * 1000

function setActiveUpdates(updates: ManagedUpdatePolicy): void {
  setManagedPolicyStateForTests({
    status: 'active',
    policy: {
      requireSignIn: false,
      offlineGraceHours: 72,
      updates,
      source: 'linux-etc'
    }
  })
}

function jsonFetch(body: unknown, status = 200): HostUpdatePolicyFetch {
  return vi.fn(async () => new Response(JSON.stringify(body), { status }))
}

describe('host update policy gate', () => {
  afterEach(() => {
    resetManagedPolicyStateForTests()
    vi.restoreAllMocks()
    vi.unstubAllEnvs()
  })

  it('allows updates without network calls when no host policy is set', async () => {
    const fetchFn = jsonFetch({})
    await expect(
      assertHostUpdateAllowed('1.4.280', undefined, { fetch: fetchFn, now: () => NOW_MS })
    ).resolves.toBeUndefined()
    expect(fetchFn).not.toHaveBeenCalled()
    expect(RUNTIME_PASSTHROUGH_CODES.has(REMOTE_UPDATE_SERVER_POLICY_BLOCKED_CODE)).toBe(true)
  })

  it.each<{
    name: string
    state: 'invalid' | ManagedUpdatePolicy
    current: string
    target: string | undefined
    publishedDaysAgo?: number | 'missing' | 'draft' | 'http-error' | 'network-error'
    allowed: boolean
  }>([
    {
      name: 'malformed policy fails closed',
      state: 'invalid',
      current: '1.4.280',
      target: '1.4.290',
      allowed: false
    },
    {
      name: 'disableUpdates blocks update',
      state: { disableUpdates: true },
      current: '1.4.280',
      target: '1.4.290',
      allowed: false
    },
    {
      name: 'disableUpdates still allows update that satisfies required minimumVersion',
      state: { disableUpdates: true, minimumVersion: '1.4.290' },
      current: '1.4.280',
      target: '1.4.290',
      allowed: true
    },
    {
      name: 'missing pin while managed is refused',
      state: { updateChannel: 'stable' },
      current: '1.4.280',
      target: undefined,
      allowed: false
    },
    {
      name: 'same or older version while managed is refused',
      state: { updateChannel: 'stable' },
      current: '1.4.290',
      target: '1.4.290',
      allowed: false
    },
    {
      name: 'stable channel refuses RC target',
      state: { updateChannel: 'stable' },
      current: '1.4.280',
      target: 'v1.4.290-rc.1',
      allowed: false
    },
    {
      name: 'stable channel allows stable target',
      state: { updateChannel: 'stable' },
      current: '1.4.280',
      target: 'v1.4.290',
      allowed: true
    },
    {
      name: 'rc channel allows RC target but refuses perf prerelease',
      state: { updateChannel: 'rc' },
      current: '1.4.280',
      target: '1.4.290-perf.1',
      allowed: false
    },
    {
      name: 'rc channel allows RC target',
      state: { updateChannel: 'rc' },
      current: '1.4.280',
      target: '1.4.290-rc.1',
      allowed: true
    },
    {
      name: 'below minimumVersion is refused',
      state: { minimumVersion: '1.4.290' },
      current: '1.4.280',
      target: '1.4.285',
      allowed: false
    },
    {
      name: 'at or above minimumVersion is allowed and bypasses delay',
      state: { minimumVersion: '1.4.290', updateDelayDays: 30 },
      current: '1.4.280',
      target: '1.4.290',
      publishedDaysAgo: 1,
      allowed: true
    },
    {
      name: 'release newer than updateDelayDays is refused',
      state: { updateDelayDays: 30 },
      current: '1.4.280',
      target: 'v1.4.290',
      publishedDaysAgo: 10,
      allowed: false
    },
    {
      name: 'release older than updateDelayDays is allowed',
      state: { updateDelayDays: 30 },
      current: '1.4.280',
      target: 'v1.4.290',
      publishedDaysAgo: 31,
      allowed: true
    },
    {
      name: 'unknown release age (HTTP 404) fails closed',
      state: { updateDelayDays: 7 },
      current: '1.4.280',
      target: '1.4.290',
      publishedDaysAgo: 'http-error',
      allowed: false
    },
    {
      name: 'unknown release age (network error) fails closed',
      state: { updateDelayDays: 7 },
      current: '1.4.280',
      target: '1.4.290',
      publishedDaysAgo: 'network-error',
      allowed: false
    },
    {
      name: 'draft release fails closed under delay',
      state: { updateDelayDays: 7 },
      current: '1.4.280',
      target: '1.4.290',
      publishedDaysAgo: 'draft',
      allowed: false
    },
    {
      name: 'missing published_at fails closed under delay',
      state: { updateDelayDays: 7 },
      current: '1.4.280',
      target: '1.4.290',
      publishedDaysAgo: 'missing',
      allowed: false
    }
  ])('$name', async ({ state, current, target, publishedDaysAgo, allowed }) => {
    if (state === 'invalid') {
      setManagedPolicyStateForTests({
        status: 'invalid',
        source: 'linux-etc',
        error: 'malformed'
      })
    } else {
      setActiveUpdates(state)
    }

    const fetchFn: HostUpdatePolicyFetch =
      publishedDaysAgo === 'network-error'
        ? vi.fn(async () => {
            throw new Error('offline')
          })
        : publishedDaysAgo === 'http-error'
          ? jsonFetch({ message: 'Not Found' }, 404)
          : publishedDaysAgo === 'draft'
            ? jsonFetch({
                draft: true,
                published_at: new Date(NOW_MS - 60 * DAY_MS).toISOString()
              })
            : publishedDaysAgo === 'missing'
              ? jsonFetch({ draft: false })
              : jsonFetch({
                  draft: false,
                  published_at: new Date(NOW_MS - (publishedDaysAgo ?? 0) * DAY_MS).toISOString()
                })

    const promise = assertHostUpdateAllowed(current, target, {
      fetch: fetchFn,
      now: () => NOW_MS
    })
    await (allowed
      ? expect(promise).resolves.toBeUndefined()
      : expect(promise).rejects.toThrow(REMOTE_UPDATE_SERVER_POLICY_BLOCKED_CODE))
  })

  it('enforces policy on remote-server-updater check, install, and snapshot while leaving download ungated', async () => {
    vi.stubEnv('ORCA_APP_VERSION', '1.4.280')
    const baseSnapshot = {
      appVersion: '1.4.280',
      runtimeId: 'rt_1',
      support: {
        installMode: 'supervised-headless-serve' as const,
        automatic: true,
        reason: 'available' as const
      },
      status: { state: 'idle' as const }
    }
    const adapter = {
      getSnapshot: vi.fn(() => baseSnapshot),
      check: vi.fn(() => baseSnapshot),
      download: vi.fn(() => baseSnapshot),
      install: vi.fn(() => ({
        accepted: true as const,
        fromVersion: '1.4.280',
        targetVersion: '1.4.290',
        runtimeId: 'rt_1'
      }))
    }
    const fetchFn = jsonFetch({
      draft: false,
      published_at: new Date(NOW_MS - 40 * DAY_MS).toISOString()
    })
    configureRemoteServerUpdater(adapter, 'supervised-headless-serve', true, fetchFn)

    setActiveUpdates({ disableUpdates: true })
    await expect(getRemoteServerUpdaterSnapshot('rt_1')).resolves.toMatchObject({
      support: {
        installMode: 'supervised-headless-serve',
        automatic: false,
        reason: 'disabled-by-host-policy'
      }
    })
    await expect(checkRemoteServerUpdater('rt_1', { targetTag: 'v1.4.290' })).rejects.toThrow(
      REMOTE_UPDATE_SERVER_POLICY_BLOCKED_CODE
    )
    await expect(
      installRemoteServerUpdater('rt_1', { expectedVersion: '1.4.290' })
    ).rejects.toThrow(REMOTE_UPDATE_SERVER_POLICY_BLOCKED_CODE)
    expect(adapter.check).not.toHaveBeenCalled()
    expect(adapter.install).not.toHaveBeenCalled()

    await expect(downloadRemoteServerUpdater('rt_1')).resolves.toEqual(baseSnapshot)
    expect(adapter.download).toHaveBeenCalledTimes(1)

    setActiveUpdates({ updateChannel: 'stable' })
    await expect(getRemoteServerUpdaterSnapshot('rt_1')).resolves.toMatchObject({
      support: { automatic: true, reason: 'available' }
    })
    await expect(checkRemoteServerUpdater('rt_1', { targetTag: 'v1.4.290-rc.1' })).rejects.toThrow(
      REMOTE_UPDATE_SERVER_POLICY_BLOCKED_CODE
    )
    await expect(checkRemoteServerUpdater('rt_1', { targetTag: 'v1.4.290' })).resolves.toEqual(
      baseSnapshot
    )
    await expect(
      installRemoteServerUpdater('rt_1', { expectedVersion: '1.4.290' })
    ).resolves.toMatchObject({ accepted: true, targetVersion: '1.4.290' })
  })

  it('pins targetTag on retry check when host advertises pinnedVersionSupported so valid policy retries succeed', async () => {
    vi.stubEnv('ORCA_APP_VERSION', '1.4.280')
    setActiveUpdates({ updateChannel: 'stable' })
    const availableSnapshot = {
      appVersion: '1.4.280',
      runtimeId: 'rt_1',
      support: {
        installMode: 'supervised-headless-serve' as const,
        automatic: true,
        reason: 'available' as const
      },
      status: { state: 'available' as const, version: '1.4.290', changelog: null },
      pinnedVersion: '1.4.290',
      pinnedVersionSupported: true as const
    }
    const downloadedSnapshot = {
      ...availableSnapshot,
      status: { state: 'downloaded' as const, version: '1.4.290' }
    }
    const checkSpy = vi.fn(() => availableSnapshot)
    configureRemoteServerUpdater(
      {
        getSnapshot: () => downloadedSnapshot,
        check: checkSpy,
        download: () => downloadedSnapshot,
        install: () => ({
          accepted: true,
          fromVersion: '1.4.280',
          targetVersion: '1.4.290',
          runtimeId: 'rt_1'
        })
      },
      'supervised-headless-serve'
    )

    const result = await downloadRemoteServerUpdate(
      {
        environmentId: 'env_1',
        name: 'Managed Server',
        phase: 'failed',
        currentVersion: '1.4.280',
        targetVersion: '1.4.290',
        progress: null,
        runtimeId: 'rt_1',
        liveTabCount: 0,
        liveLeafCount: 0,
        support: availableSnapshot.support,
        error: 'remote_update_download_incomplete'
      },
      {
        getRuntimeStatus: vi.fn(),
        getUpdaterStatus: async () => downloadedSnapshot,
        check: async (_envId, opts) => await checkRemoteServerUpdater('rt_1', opts),
        download: async () => await downloadRemoteServerUpdater('rt_1'),
        install: vi.fn(),
        wait: async () => {}
      },
      () => {},
      {
        from: {
          ...availableSnapshot,
          status: { state: 'error', message: 'download failed', failurePhase: 'download' }
        }
      }
    )

    expect(checkSpy).toHaveBeenCalledWith(
      'rt_1',
      expect.objectContaining({ targetTag: 'v1.4.290' })
    )
    expect(result.phase).toBe('downloaded')
  })
})
