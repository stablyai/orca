import { afterEach, expect, it, vi } from 'vitest'
import { createDefaultLocalOrcaProfile } from '../../../shared/orca-profiles/orca-profiles'
import {
  isOrcaCloudTeamFeatureBlocked,
  ORCA_CLOUD_TEAM_POLICY_FLAGS as flags
} from '../../../shared/orca-profiles/orca-cloud-team-policy'
import {
  captureAgentCliPolicy,
  checkTeamPolicyExpiry,
  getActiveAgentCliPolicy,
  getActiveManagedAuthGate,
  getActiveOrcaSessionAccount,
  getActiveTeamCapabilities,
  initializeActiveTeamProfile,
  isActiveCloudFlagOn,
  isActiveManagedAuthBlocked,
  isTeamFeatureBlocked,
  observeActiveTeamProfile,
  observeActiveTeamSession
} from './active-team-capabilities'
import {
  resetManagedPolicyStateForTests,
  setManagedPolicyStateForTests
} from '../managed-policy/managed-policy-state'
import * as refresh from './profile-cloud-capability-refresh'
import { OrcaAccountService } from '../orca-account-service'
import { scheduleTeamPolicyRefresh } from './team-policy-refresh'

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
    connect(session)
    await vi.advanceTimersByTimeAsync(15_000)
    expect(refreshAuth).toHaveBeenCalledTimes(1)
    expect(isTeamFeatureBlocked(flags.mobileRelay)).toBe(true)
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

it('refreshes personal account capabilities 15 s after start, then hourly', async () => {
  vi.useFakeTimers()
  const cloud = {
    userId: 'user_personal',
    cloudProfileId: 'cloud_personal',
    email: 'personal@example.test',
    linkedAt: 1
  }
  const profile = { ...createDefaultLocalOrcaProfile(1), cloud }
  const connect = initializeActiveTeamProfile('/orca-personal', profile)
  const session = {
    accessToken: 'access',
    refreshToken: 'refresh',
    expiresAt: 2,
    identity: cloud,
    capabilities: { flags: {}, refreshedAt: 1 },
    organizations: []
  }
  const updated = {
    flags: { 'feature.example': true },
    refreshedAt: 2
  }
  const refreshAuth = vi.fn<OrcaAccountService['refreshAuth']>().mockImplementation(async () => {
    observeActiveTeamSession('/orca-personal', profile.id, { ...session, capabilities: updated })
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
        capabilities: updated
      }
    }
  })
  const stop = scheduleTeamPolicyRefresh({ refreshAuth })
  try {
    connect(session)
    await vi.advanceTimersByTimeAsync(14_999)
    expect(refreshAuth).toHaveBeenCalledTimes(0)
    await vi.advanceTimersByTimeAsync(1)
    expect(refreshAuth).toHaveBeenCalledTimes(1)
    expect(refreshAuth).toHaveBeenCalledWith({ notifyUnchanged: false })
    expect(isActiveCloudFlagOn('feature.example')).toBe(true)

    await vi.advanceTimersByTimeAsync(15 * 60_000)
    expect(refreshAuth).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(45 * 60_000)
    expect(refreshAuth).toHaveBeenCalledTimes(2)
  } finally {
    stop()
    vi.useRealTimers()
  }
})

it('keeps Team denials from a policy-only snapshot without satisfying the managed sign-in gate', () => {
  const cloud = {
    userId: 'user_a',
    cloudProfileId: 'cloud_a',
    email: 'a@example.test',
    linkedAt: 1,
    activeOrgId: 'org_a'
  }
  const profile = { ...createDefaultLocalOrcaProfile(1), cloud }
  const capabilities = {
    flags: { team_settings: true, 'relay.use': false },
    teamPolicy: { orgIds: ['org_a'] },
    refreshedAt: Date.now()
  }
  const policyOnlySession = {
    accessToken: '',
    refreshToken: '',
    policyOnly: true,
    expiresAt: Date.now() + 60_000,
    identity: cloud,
    capabilities,
    organizations: [{ orgId: 'org_a', name: 'Acme' }]
  }
  try {
    initializeActiveTeamProfile('/orca-policy-only', profile)(policyOnlySession)
    // Without a managed gate the snapshot's explicit denial still applies...
    expect(isTeamFeatureBlocked(flags.mobileRelay)).toBe(true)
    expect(getActiveOrcaSessionAccount()).toBeNull()

    // ...but under requireSignIn it must not count as connected.
    setManagedPolicyStateForTests({
      status: 'active',
      policy: {
        requireSignIn: true,
        allowedOrgIds: ['org_a'],
        offlineGraceHours: 72,
        source: 'dev-override'
      }
    })
    expect(isActiveManagedAuthBlocked()).toBe(true)
    expect(getActiveManagedAuthGate()?.reason).toBe('sign-in-required')

    // A real token-bearing session for the allowed org satisfies the gate.
    observeActiveTeamSession('/orca-policy-only', profile.id, {
      ...policyOnlySession,
      accessToken: 'access',
      refreshToken: 'refresh',
      policyOnly: undefined
    })
    expect(isActiveManagedAuthBlocked()).toBe(false)
    expect(getActiveOrcaSessionAccount()).toBe('user_a')
  } finally {
    resetManagedPolicyStateForTests()
    observeActiveTeamSession('/orca-policy-only', profile.id, undefined)
  }
})

it('drops policy-only denials at snapshot expiry in-process, matching the restart read', () => {
  vi.useFakeTimers({ toFake: ['Date'], now: 10_000 })
  const cloud = {
    userId: 'user_a',
    cloudProfileId: 'cloud_a',
    email: 'a@example.test',
    linkedAt: 1,
    activeOrgId: 'org_a'
  }
  const profile = { ...createDefaultLocalOrcaProfile(1), cloud }
  try {
    initializeActiveTeamProfile(
      '/orca-expire',
      profile
    )({
      accessToken: '',
      refreshToken: '',
      policyOnly: true,
      expiresAt: 70_000,
      identity: cloud,
      capabilities: {
        flags: { team_settings: true, 'relay.use': false },
        teamPolicy: { orgIds: ['org_a'] },
        refreshedAt: 10_000
      },
      organizations: [{ orgId: 'org_a', name: 'Acme' }]
    })
    expect(isTeamFeatureBlocked(flags.mobileRelay)).toBe(true)
    const start = captureAgentCliPolicy()

    vi.setSystemTime(70_001)
    expect(isTeamFeatureBlocked(flags.mobileRelay)).toBe(false)
    expect(getActiveTeamCapabilities()).toBeUndefined()
    checkTeamPolicyExpiry()
    expect(captureAgentCliPolicy().policyGeneration).toBeGreaterThan(start.policyGeneration)
  } finally {
    observeActiveTeamSession('/orca-expire', profile.id, undefined)
    vi.useRealTimers()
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

afterEach(() => {
  vi.useRealTimers()
})

it('fences a rapid policy reversal synchronously but keeps an unchanged fresh receipt valid', () => {
  vi.useFakeTimers({ toFake: ['Date'], now: 10_000 })
  const cloud = { userId: 'u', cloudProfileId: 'c', email: 'u@example.test', linkedAt: 1 }
  const profile = { ...createDefaultLocalOrcaProfile(1), cloud }
  initializeActiveTeamProfile('/scope', profile)
  const apply = (agentCliUpdateMode: 'auto' | 'off', receivedAt = 10_000) =>
    observeActiveTeamSession('/scope', profile.id, {
      identity: cloud,
      accessToken: 'a',
      refreshToken: 'r',
      expiresAt: 20_000,
      capabilities: {
        flags: { team_settings: true },
        refreshedAt: 1,
        receivedAt,
        refreshedAtSource: 'server',
        teamPolicy: { orgIds: ['o'], agentCliUpdateMode }
      }
    })
  apply('auto')
  const start = captureAgentCliPolicy()
  apply('auto', 10_100)
  expect(captureAgentCliPolicy()).toBe(start)
  apply('off')
  apply('auto')
  expect(captureAgentCliPolicy().policyGeneration).toBe(start.policyGeneration + 2)
  vi.setSystemTime(1_810_001)
  observeActiveTeamProfile('/scope', profile)
  expect(captureAgentCliPolicy().policyGeneration).toBe(start.policyGeneration + 3)
  expect(getActiveAgentCliPolicy()).toBe('pending')
  checkTeamPolicyExpiry()
  expect(captureAgentCliPolicy().policyGeneration).toBe(start.policyGeneration + 3)
  observeActiveTeamSession('/scope', profile.id, undefined)
  expect(getActiveAgentCliPolicy()).toBe('pending')
  observeActiveTeamProfile('/scope', createDefaultLocalOrcaProfile(1))
  expect(getActiveAgentCliPolicy()).toBe('member')
})

it('publishes newly trusted CLI authority with unchanged flags and policy', async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: 10_000 })
  const onAuthMutation = vi.fn()
  const account = new OrcaAccountService({
    openBrowser: async () => {},
    userDataPath: () => '/scope',
    hooks: { onAuthMutation }
  })
  const auth = {
    activeProfileId: 'p',
    configured: true,
    state: 'connected' as const,
    persistence: 'encrypted' as const,
    cloud: { userId: 'u', cloudProfileId: 'c', email: 'u@example.test', linkedAt: 1 },
    capabilities: {
      flags: { team_settings: true },
      refreshedAt: 1,
      receivedAt: 10_000,
      refreshedAtSource: 'server' as const,
      teamPolicy: { orgIds: ['o'], agentCliUpdateMode: 'auto' as const }
    }
  }
  const read = vi.spyOn(account, 'getAuthStatus').mockReturnValue({
    ...auth,
    capabilities: { ...auth.capabilities, refreshedAtSource: 'fallback' }
  })
  const request = vi
    .spyOn(refresh, 'refreshCurrentOrcaProfileAuth')
    .mockResolvedValue({ status: 'refreshed', auth, activeProfileId: 'p', profiles: [] })
  try {
    await account.refreshAuth({ notifyUnchanged: false })
    read.mockReturnValue(auth)
    await account.refreshAuth({ notifyUnchanged: false })
    expect(onAuthMutation).toHaveBeenCalledOnce()
  } finally {
    request.mockRestore()
  }
})
