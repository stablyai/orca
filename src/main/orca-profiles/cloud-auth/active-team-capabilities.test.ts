import { expect, it, vi } from 'vitest'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { closeTestStores, createSqliteTestStore } from '../../persistence/persistence-test-harness'
import { Store } from '../../persistence/loading-store/store'
import { createDefaultLocalOrcaProfile } from '../../../shared/orca-profiles/orca-profiles'
import {
  isOrcaCloudTeamFeatureBlocked,
  ORCA_CLOUD_TEAM_POLICY_FLAGS as flags
} from '../../../shared/orca-profiles/orca-cloud-team-policy'
import {
  initializeActiveTeamProfile,
  isActiveCloudFlagOn,
  isTeamFeatureBlocked,
  observeActiveTeamProfile,
  observeActiveTeamSession
} from './active-team-capabilities'
import type { OrcaAccountService } from '../orca-account-service'
import { allowCloudPolicyRefresh, scheduleTeamPolicyRefresh } from './team-policy-refresh'

it('keeps membership policy on the personal account without carrying it across account identities', () => {
  const cloud = {
    userId: 'user_a',
    cloudProfileId: 'cloud_a',
    email: 'a@example.test',
    linkedAt: 1
  }
  const profile = { ...createDefaultLocalOrcaProfile(1), cloud }
  const capabilities = {
    flags: { team_settings: true, 'relay.use': false },
    teamPolicy: { orgIds: ['org_a'] },
    refreshedAt: 1
  }
  const finish = initializeActiveTeamProfile('/orca', {
    ...profile,
    cloud: { ...cloud, activeOrgId: 'org_a' }
  })
  finish({
    accessToken: 'access',
    refreshToken: 'refresh',
    expiresAt: 2,
    identity: cloud,
    capabilities
  })

  observeActiveTeamProfile('/orca', profile)
  expect(isTeamFeatureBlocked(flags.mobileRelay)).toBe(true)
  expect(
    isOrcaCloudTeamFeatureBlocked(
      {
        activeProfileId: profile.id,
        configured: true,
        state: 'connected',
        persistence: 'encrypted',
        cloud,
        capabilities
      },
      flags.mobileRelay
    )
  ).toBe(true)

  observeActiveTeamProfile('/orca', { ...profile, cloud: { ...cloud, userId: 'user_b' } })
  expect(isTeamFeatureBlocked(flags.mobileRelay)).toBe(false)
})

it('discovers new policies on a connected account and cancels discovery at sign-out', async () => {
  vi.useFakeTimers()
  const cloud = {
    userId: 'user_a',
    cloudProfileId: 'cloud_a',
    email: 'a@example.test',
    linkedAt: 1
  }
  const profile = { ...createDefaultLocalOrcaProfile(1), cloud }
  const connect = initializeActiveTeamProfile('/orca', profile)
  const session = {
    accessToken: 'access',
    refreshToken: 'refresh',
    expiresAt: 2,
    identity: cloud,
    capabilities: { flags: {}, refreshedAt: 1 },
    organizations: [{ orgId: 'org_a', name: 'Acme' }]
  }
  const governed = {
    flags: { team_settings: true, 'relay.use': false },
    teamPolicy: { orgIds: ['org_a'] },
    refreshedAt: 2
  }
  const refreshAuth = vi.fn<OrcaAccountService['refreshAuth']>().mockImplementation(async () => {
    observeActiveTeamSession('/orca', profile.id, { ...session, capabilities: governed })
    return {
      status: 'refreshed',
      activeProfileId: profile.id,
      profiles: [profile],
      auth: {
        activeProfileId: profile.id,
        configured: true,
        state: 'connected',
        persistence: 'encrypted',
        cloud,
        capabilities: governed
      }
    }
  })
  const stop = scheduleTeamPolicyRefresh({ refreshAuth })
  try {
    const privateSettings = { privacyModeEnabled: true }
    connect({ ...session, organizations: [] })
    expect(allowCloudPolicyRefresh(privateSettings)).toBe(false)
    observeActiveTeamSession('/orca', profile.id, session)
    expect(allowCloudPolicyRefresh(privateSettings)).toBe(false)
    await vi.advanceTimersByTimeAsync(15_000)
    expect(refreshAuth).toHaveBeenCalledTimes(1)
    expect(isTeamFeatureBlocked(flags.mobileRelay)).toBe(true)
    expect(allowCloudPolicyRefresh(privateSettings)).toBe(true)
    await vi.advanceTimersByTimeAsync(15 * 60_000)
    expect(refreshAuth).toHaveBeenCalledTimes(2)

    observeActiveTeamSession('/orca', profile.id, undefined)
    await vi.advanceTimersByTimeAsync(60 * 60_000)
    expect(refreshAuth).toHaveBeenCalledTimes(2)
  } finally {
    stop()
    vi.useRealTimers()
  }
})

it('resumes policy discovery when host privacy settings allow it', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'orca-policy-privacy-'))
  const store = createSqliteTestStore(Store, { dataFile: join(directory, 'orca-data.json') })
  const cloud = {
    userId: 'user_privacy',
    cloudProfileId: 'cloud_privacy',
    email: 'privacy@example.test',
    linkedAt: 1
  }
  const profile = { ...createDefaultLocalOrcaProfile(1), cloud }
  const session = {
    accessToken: 'access',
    refreshToken: 'refresh',
    expiresAt: 2,
    identity: cloud,
    capabilities: { flags: {}, refreshedAt: 1 }
  }
  const member = { ...session, organizations: [{ orgId: 'org_a', name: 'Acme' }] }
  const governed = {
    ...member,
    capabilities: {
      flags: { team_settings: true },
      teamPolicy: { orgIds: ['org_a'] },
      refreshedAt: 2
    }
  }
  const refreshAuth = vi.fn<OrcaAccountService['refreshAuth']>().mockResolvedValue({
    status: 'refreshed',
    activeProfileId: profile.id,
    profiles: [profile],
    auth: {
      activeProfileId: profile.id,
      configured: true,
      state: 'connected',
      persistence: 'encrypted',
      cloud,
      capabilities: session.capabilities
    }
  })
  vi.useFakeTimers()
  const stop = scheduleTeamPolicyRefresh({ refreshAuth }, store)
  try {
    store.updateSettings({ privacyModeEnabled: true }, { notifyListeners: true })
    initializeActiveTeamProfile(directory, profile)(session)
    await vi.advanceTimersByTimeAsync(60 * 60_000)
    observeActiveTeamSession(directory, profile.id, member)
    await vi.advanceTimersByTimeAsync(60 * 60_000)
    expect(refreshAuth).toHaveBeenCalledTimes(0)

    observeActiveTeamSession(directory, profile.id, governed)
    await vi.advanceTimersByTimeAsync(15_000)
    expect(refreshAuth).toHaveBeenCalledTimes(1)

    observeActiveTeamSession(directory, profile.id, member)
    store.updateSettings({ privacyModeEnabled: false }, { notifyListeners: true })
    await vi.advanceTimersByTimeAsync(60 * 60_000)
    expect(refreshAuth).toHaveBeenCalledTimes(2)
  } finally {
    stop()
    observeActiveTeamSession(directory, profile.id, undefined)
    vi.useRealTimers()
    await closeTestStores()
    await rm(directory, { recursive: true, force: true })
  }
})

it('reads an account flag as off when the session has no flags', () => {
  const cloud = {
    userId: 'user_f',
    cloudProfileId: 'cloud_f',
    email: 'f@example.test',
    linkedAt: 1
  }
  const profile = { ...createDefaultLocalOrcaProfile(1), cloud }
  initializeActiveTeamProfile(
    '/orca-flags',
    profile
  )({
    accessToken: 'access',
    refreshToken: 'refresh',
    expiresAt: 2,
    identity: cloud,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a stored session missing its flags, which the type rules out
    capabilities: { refreshedAt: 1 } as never
  })
  expect(isActiveCloudFlagOn('relay.oneLink')).toBe(false)
})
